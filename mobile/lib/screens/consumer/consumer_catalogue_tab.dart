import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../../core/formatters.dart';
import '../../state/app_state.dart';

class ConsumerCatalogueTab extends StatefulWidget {
  final Map<String, dynamic>? cutoff;
  final List<Map<String, dynamic>> offers;
  final VoidCallback onSubscribed;

  const ConsumerCatalogueTab({
    super.key,
    required this.cutoff,
    required this.offers,
    required this.onSubscribed,
  });

  @override
  State<ConsumerCatalogueTab> createState() => _ConsumerCatalogueTabState();
}

class _ConsumerCatalogueTabState extends State<ConsumerCatalogueTab> {
  List<Map<String, dynamic>> _products = [];
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final res = await context.read<AppState>().api.get('/api/products');
      if (mounted) {
        setState(() => _products = List<Map<String, dynamic>>.from(res['products'] ?? []));
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _openSubscribeSheet(Map<String, dynamic> product) {
    int quantity = 1;
    String frequency = 'DAILY';
    final selectedWeekdays = <int>{1, 3, 5};
    String instructions = 'Leave at the door';
    final earliest = widget.cutoff?['earliestEditableDate'] ??
        DateTime.now().add(const Duration(days: 1)).toIso8601String().substring(0, 10);
    DateTime startDate = DateTime.parse(earliest);

    final first7Offer = widget.offers.where((o) => o['type'] == 'FIRST_N_DAYS_PRICE').firstOrNull;
    final showsMilkOffer = first7Offer != null && product['category'] == 'MILK';

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModalState) {
          final startStr =
              '${startDate.year}-${startDate.month.toString().padLeft(2, '0')}-${startDate.day.toString().padLeft(2, '0')}';
          return Padding(
            padding: EdgeInsets.only(
              left: 20,
              right: 20,
              top: 20,
              bottom: MediaQuery.of(ctx).viewInsets.bottom + 20,
            ),
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text('${product['emoji']} Subscribe: ${product['name']} (${product['unit']})',
                      style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
                  Text('${formatInr(product['price_paise'])} per unit',
                      style: const TextStyle(color: Color(0xFF5D7066))),
                  if (showsMilkOffer) ...[
                    const SizedBox(height: 10),
                    Container(
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: const Color(0xFFE6F4EC),
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: Text(
                        '🎁 ${first7Offer['title']}: New subscribers pay ₹1/unit (saving ${formatInr((product['price_paise'] as int) - 100)}/day) for first ${first7Offer['first_n_days']} days!',
                        style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700, color: Color(0xFF146C43)),
                      ),
                    ),
                  ],
                  const SizedBox(height: 14),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      const Text('Quantity per delivery', style: TextStyle(fontWeight: FontWeight.w600)),
                      Row(
                        children: [
                          IconButton(
                            onPressed: quantity > 1 ? () => setModalState(() => quantity--) : null,
                            icon: const Icon(Icons.remove_circle_outline),
                          ),
                          Text('$quantity', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
                          IconButton(
                            onPressed: () => setModalState(() => quantity++),
                            icon: const Icon(Icons.add_circle_outline),
                          ),
                        ],
                      ),
                    ],
                  ),
                  const SizedBox(height: 10),
                  const Text('Frequency', style: TextStyle(fontWeight: FontWeight.w600)),
                  const SizedBox(height: 6),
                  SegmentedButton<String>(
                    segments: const [
                      ButtonSegment(value: 'DAILY', label: Text('Daily')),
                      ButtonSegment(value: 'ALTERNATE_DAYS', label: Text('Alternate')),
                      ButtonSegment(value: 'WEEKDAYS', label: Text('Weekdays')),
                    ],
                    selected: {frequency},
                    onSelectionChanged: (s) => setModalState(() => frequency = s.first),
                  ),
                  if (frequency == 'WEEKDAYS') ...[
                    const SizedBox(height: 10),
                    Wrap(
                      spacing: 6,
                      children: List.generate(7, (idx) {
                        const labels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
                        final selected = selectedWeekdays.contains(idx);
                        return FilterChip(
                          label: Text(labels[idx]),
                          selected: selected,
                          onSelected: (v) => setModalState(() {
                            if (v) {
                              selectedWeekdays.add(idx);
                            } else if (selectedWeekdays.length > 1) {
                              selectedWeekdays.remove(idx);
                            }
                          }),
                        );
                      }),
                    ),
                  ],
                  const SizedBox(height: 12),
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    title: const Text('Start Date'),
                    subtitle: Text(startStr),
                    trailing: const Icon(Icons.calendar_today),
                    onTap: () async {
                      final picked = await showDatePicker(
                        context: ctx,
                        initialDate: startDate,
                        firstDate: DateTime.parse(earliest),
                        lastDate: DateTime.now().add(const Duration(days: 60)),
                      );
                      if (picked != null) setModalState(() => startDate = picked);
                    },
                  ),
                  DropdownButtonFormField<String>(
                    initialValue: instructions,
                    decoration: const InputDecoration(labelText: 'Delivery Instructions'),
                    items: const [
                      DropdownMenuItem(value: 'Leave at the door', child: Text('Leave at the door')),
                      DropdownMenuItem(value: 'Ring the bell', child: Text('Ring the bell')),
                      DropdownMenuItem(value: 'Hang the bag on the gate', child: Text('Hang the bag on the gate')),
                      DropdownMenuItem(value: 'Leave with security', child: Text('Leave with security')),
                    ],
                    onChanged: (v) => instructions = v ?? instructions,
                  ),
                  const SizedBox(height: 16),
                  FilledButton(
                    onPressed: () async {
                      try {
                        final res = await context.read<AppState>().api.post('/api/subscriptions', {
                          'productId': product['id'],
                          'quantity': quantity,
                          'frequency': frequency,
                          'weekdays': selectedWeekdays.toList(),
                          'startDate': startStr,
                          'deliveryInstructions': instructions,
                        });
                        if (ctx.mounted) Navigator.pop(ctx);
                        if (mounted) {
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(content: Text(res['message'] ?? 'Subscribed!')),
                          );
                          widget.onSubscribed();
                        }
                      } catch (e) {
                        if (ctx.mounted) {
                          ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text(e.toString())));
                        }
                      }
                    },
                    child: const Text('Start Subscription'),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }

  Future<void> _addOneTime(Map<String, dynamic> product) async {
    try {
      final res = await context.read<AppState>().api.post('/api/addons', {
        'productId': product['id'],
        'quantity': 1,
      });
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(res['message'] ?? 'One-time add-on scheduled!')),
      );
      widget.onSubscribed();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const Center(child: CircularProgressIndicator());
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView.builder(
        padding: const EdgeInsets.all(16),
        itemCount: _products.length,
        itemBuilder: (ctx, i) {
          final p = _products[i];
          return Card(
            margin: const EdgeInsets.only(bottom: 12),
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Container(
                        width: 52,
                        height: 52,
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          color: const Color(0xFFE6F4EC),
                          borderRadius: BorderRadius.circular(14),
                        ),
                        child: Text(p['emoji'] ?? '🥛', style: const TextStyle(fontSize: 28)),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text('${p['name']} • ${p['unit']}',
                                style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15.5)),
                            Text(p['description'] ?? '',
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(color: Color(0xFF5D7066), fontSize: 12)),
                          ],
                        ),
                      ),
                      Text(formatInr(p['price_paise']),
                          style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 17, color: Color(0xFF146C43))),
                    ],
                  ),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Expanded(
                        child: FilledButton(
                          onPressed: () => _openSubscribeSheet(p),
                          child: const Text('Subscribe'),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: OutlinedButton(
                          onPressed: () => _addOneTime(p),
                          child: const Text('+1 Add-on Tomorrow'),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }
}
