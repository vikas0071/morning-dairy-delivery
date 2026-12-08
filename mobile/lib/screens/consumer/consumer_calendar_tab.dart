import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../../core/formatters.dart';
import '../../state/app_state.dart';

class ConsumerCalendarTab extends StatefulWidget {
  const ConsumerCalendarTab({super.key});

  @override
  State<ConsumerCalendarTab> createState() => _ConsumerCalendarTabState();
}

class _ConsumerCalendarTabState extends State<ConsumerCalendarTab> {
  DateTime _month = DateTime(DateTime.now().year, DateTime.now().month);
  List<Map<String, dynamic>> _days = [];
  Map<String, dynamic>? _selectedDay;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _loadMonth();
  }

  String get _monthStr => '${_month.year}-${_month.month.toString().padLeft(2, '0')}';

  Future<void> _loadMonth() async {
    setState(() => _loading = true);
    try {
      final res = await context.read<AppState>().api.get('/api/consumer/calendar?month=$_monthStr');
      if (mounted) {
        final days = List<Map<String, dynamic>>.from(res['days'] ?? []);
        setState(() {
          _days = days;
          _selectedDay = days.isNotEmpty ? days.first : null;
        });
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Color _statusColor(String status) {
    switch (status) {
      case 'DELIVERED':
        return const Color(0xFF16A34A);
      case 'SKIPPED':
        return const Color(0xFFF59E0B);
      case 'PAUSED':
        return const Color(0xFF64748B);
      case 'NOT_DELIVERED':
        return const Color(0xFFDC2626);
      case 'SCHEDULED':
        return const Color(0xFF0D9488);
      default:
        return const Color(0xFFE2E8F0);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              IconButton(
                onPressed: () {
                  setState(() => _month = DateTime(_month.year, _month.month - 1));
                  _loadMonth();
                },
                icon: const Icon(Icons.chevron_left),
              ),
              Text(_monthStr, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
              IconButton(
                onPressed: () {
                  setState(() => _month = DateTime(_month.year, _month.month + 1));
                  _loadMonth();
                },
                icon: const Icon(Icons.chevron_right),
              ),
            ],
          ),
        ),
        Wrap(
          spacing: 10,
          children: [
            _legend('Delivered', const Color(0xFF16A34A)),
            _legend('Scheduled', const Color(0xFF0D9488)),
            _legend('Skipped', const Color(0xFFF59E0B)),
            _legend('Paused', const Color(0xFF64748B)),
            _legend('Missed', const Color(0xFFDC2626)),
          ],
        ),
        const SizedBox(height: 10),
        if (_loading)
          const Expanded(child: Center(child: CircularProgressIndicator()))
        else
          Expanded(
            child: ListView(
              padding: const EdgeInsets.all(16),
              children: [
                GridView.builder(
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                    crossAxisCount: 7,
                    mainAxisSpacing: 6,
                    crossAxisSpacing: 6,
                  ),
                  itemCount: _days.length,
                  itemBuilder: (_, idx) {
                    final d = _days[idx];
                    final status = d['status'] as String;
                    final dayNum = (d['date'] as String).split('-').last;
                    final isSelected = _selectedDay?['date'] == d['date'];
                    return InkWell(
                      onTap: () => setState(() => _selectedDay = d),
                      borderRadius: BorderRadius.circular(10),
                      child: Container(
                        decoration: BoxDecoration(
                          color: _statusColor(status).withValues(alpha: status == 'NONE' ? 0.3 : 0.18),
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(
                            color: isSelected ? Colors.black : _statusColor(status),
                            width: isSelected ? 2 : 1,
                          ),
                        ),
                        child: Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Text(dayNum, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13)),
                            Container(
                              width: 7,
                              height: 7,
                              margin: const EdgeInsets.only(top: 2),
                              decoration: BoxDecoration(color: _statusColor(status), shape: BoxShape.circle),
                            ),
                          ],
                        ),
                      ),
                    );
                  },
                ),
                const SizedBox(height: 16),
                if (_selectedDay != null)
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(14),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '${_selectedDay!['date']} • ${friendlyReason(_selectedDay!['status'])}',
                            style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800),
                          ),
                          if (_selectedDay!['reason'] != null)
                            Padding(
                              padding: const EdgeInsets.only(top: 4),
                              child: Text('Reason: ${friendlyReason(_selectedDay!['reason'])}',
                                  style: const TextStyle(color: Colors.red)),
                            ),
                          const SizedBox(height: 8),
                          if ((_selectedDay!['items'] as List).isEmpty)
                            const Text('No items on this day.', style: TextStyle(color: Colors.grey))
                          else
                            ...(_selectedDay!['items'] as List).map((item) => ListTile(
                                  dense: true,
                                  contentPadding: EdgeInsets.zero,
                                  title: Text('${item['emoji'] ?? '🥛'} ${item['quantity']}x ${item['name']}'),
                                  trailing: Text(formatInr(item['lineTotalPaise']),
                                      style: const TextStyle(fontWeight: FontWeight.w700)),
                                )),
                        ],
                      ),
                    ),
                  ),
              ],
            ),
          ),
      ],
    );
  }

  Widget _legend(String label, Color color) => Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(width: 10, height: 10, decoration: BoxDecoration(color: color, shape: BoxShape.circle)),
          const SizedBox(width: 4),
          Text(label, style: const TextStyle(fontSize: 11)),
        ],
      );
}
