import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../../core/formatters.dart';
import '../../state/app_state.dart';

class ConsumerHomeTab extends StatelessWidget {
  final Map<String, dynamic>? homeData;
  final bool loading;
  final String? error;
  final Future<void> Function() onRefresh;
  final VoidCallback onGoToCatalogue;
  final VoidCallback onGoToWallet;

  const ConsumerHomeTab({
    super.key,
    required this.homeData,
    required this.loading,
    required this.error,
    required this.onRefresh,
    required this.onGoToCatalogue,
    required this.onGoToWallet,
  });

  Future<void> _skipTomorrow(BuildContext context, String subId) async {
    try {
      final res = await context.read<AppState>().api.post('/api/subscriptions/$subId/skip-tomorrow');
      if (!context.mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(res['message'] ?? 'Updated!'), duration: const Duration(seconds: 4)),
      );
      await onRefresh();
    } catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  Future<void> _changeQuantity(BuildContext context, Map<String, dynamic> sub, int nextQty) async {
    if (nextQty < 1) return;
    try {
      final res = await context.read<AppState>().api.patch('/api/subscriptions/${sub['id']}', {'quantity': nextQty});
      if (!context.mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(res['message'] ?? 'Quantity updated')));
      await onRefresh();
    } catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  Future<void> _pauseVacation(BuildContext context, Map<String, dynamic> sub) async {
    final now = DateTime.now();
    final range = await showDateRangePicker(
      context: context,
      firstDate: now,
      lastDate: now.add(const Duration(days: 60)),
      helpText: 'Select Vacation Pause Dates',
    );
    if (range == null || !context.mounted) return;
    String fmt(DateTime d) => '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
    try {
      final res = await context.read<AppState>().api.patch('/api/subscriptions/${sub['id']}', {
        'pauseStart': fmt(range.start),
        'pauseEnd': fmt(range.end),
      });
      if (!context.mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(res['message'] ?? 'Vacation pause set')));
      await onRefresh();
    } catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  Future<void> _clearPause(BuildContext context, String subId) async {
    try {
      await context.read<AppState>().api.patch('/api/subscriptions/$subId', {'clearPause': true});
      await onRefresh();
    } catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  Future<void> _editInstructions(BuildContext context, String current) async {
    final presets = ['Leave at the door', 'Ring the bell', 'Hang the bag on the gate', 'Leave with security'];
    final ctrl = TextEditingController(text: current);
    final chosen = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Delivery Instructions'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: presets
                  .map((p) => ActionChip(label: Text(p), onPressed: () => ctrl.text = p))
                  .toList(),
            ),
            const SizedBox(height: 12),
            TextField(controller: ctrl, decoration: const InputDecoration(labelText: 'Custom note')),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, ctrl.text), child: const Text('Save')),
        ],
      ),
    );
    if (chosen == null || chosen.trim().isEmpty || !context.mounted) return;
    final state = context.read<AppState>();
    await state.api.patch('/api/me/instructions', {'deliveryInstructions': chosen.trim()});
    await state.refreshUser();
    await onRefresh();
  }

  @override
  Widget build(BuildContext context) {
    if (loading && homeData == null) {
      return const Center(child: CircularProgressIndicator());
    }
    if (error != null && homeData == null) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text('Could not load home: $error'),
            const SizedBox(height: 8),
            FilledButton(onPressed: onRefresh, child: const Text('Retry')),
          ],
        ),
      );
    }

    final data = homeData!;
    final user = data['user'] as Map<String, dynamic>;
    final cutoff = data['cutoff'] as Map<String, dynamic>;
    final wallet = data['walletCoverage'] as Map<String, dynamic>;
    final gamification = data['gamification'] as Map<String, dynamic>;
    final subs = List<Map<String, dynamic>>.from(data['subscriptions'] ?? []);
    final skippedSubIds = Set<String>.from(data['tomorrowSkips'] ?? []);
    final tomorrowItems = List<Map<String, dynamic>>.from(data['tomorrowItems'] ?? []);
    final todayDelivery = data['todayDelivery'] as Map<String, dynamic>?;
    final offers = List<Map<String, dynamic>>.from(data['offers'] ?? []);

    final isLocked = cutoff['isTomorrowLocked'] == true;
    final isLowBal = wallet['isLowBalance'] == true;

    return RefreshIndicator(
      onRefresh: onRefresh,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          // Low Balance Warning Banner (< 2 days coverage)
          if (isLowBal)
            Container(
              margin: const EdgeInsets.only(bottom: 12),
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: const Color(0xFFFFF3CD),
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: const Color(0xFFF59E0B)),
              ),
              child: Row(
                children: [
                  const Icon(Icons.warning_amber_rounded, color: Color(0xFFB45309)),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      'Low Balance: ${formatInr(wallet['balancePaise'])} covers ~${wallet['estimatedDaysCovered']} days (< ${wallet['lowBalanceThresholdDays']} days). Recharge to avoid missed milk!',
                      style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 12.5, color: Color(0xFF78350F)),
                    ),
                  ),
                  TextButton(onPressed: onGoToWallet, child: const Text('Recharge')),
                ],
              ),
            ),

          // Streak & Gamification Hero Card
          Container(
            padding: const EdgeInsets.all(18),
            decoration: BoxDecoration(
              gradient: const LinearGradient(colors: [Color(0xFF146C43), Color(0xFF1E8E5A)]),
              borderRadius: BorderRadius.circular(18),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: Row(
                        children: [
                          const Text('🔥', style: TextStyle(fontSize: 26)),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  '${gamification['streakCount']}-Day Streak',
                                  style: const TextStyle(color: Colors.white, fontSize: 17, fontWeight: FontWeight.w800),
                                ),
                                Text(
                                  '${gamification['tier']} • Wallet ${formatInr(wallet['balancePaise'])}',
                                  style: const TextStyle(color: Colors.white70, fontSize: 12),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 8),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                      decoration: BoxDecoration(
                        color: Colors.white.withValues(alpha: 0.18),
                        borderRadius: BorderRadius.circular(999),
                      ),
                      child: Text(
                        '🥛 ${wallet['bottlesDue']} due',
                        style: const TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w600),
                      ),
                    ),
                  ],
                ),
                if (gamification['nextMilestone'] != null) ...[
                  const SizedBox(height: 12),
                  Text(
                    'Next Reward: ${gamification['nextMilestone']['badgeName']} (${gamification['nextMilestone']['days']}d)',
                    style: const TextStyle(color: Colors.white, fontSize: 12),
                  ),
                  const SizedBox(height: 6),
                  LinearProgressIndicator(
                    value: ((gamification['streakCount'] as num) / (gamification['nextMilestone']['days'] as num))
                        .clamp(0.0, 1.0)
                        .toDouble(),
                    backgroundColor: Colors.white24,
                    color: const Color(0xFFFDE047),
                    minHeight: 7,
                    borderRadius: BorderRadius.circular(99),
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(height: 12),

          // Cutoff Banner (IST)
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: isLocked ? const Color(0xFFFFE8E8) : const Color(0xFFE6F4EC),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Row(
              children: [
                Icon(isLocked ? Icons.lock_clock : Icons.schedule,
                    color: isLocked ? const Color(0xFFC92A2A) : const Color(0xFF146C43)),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    isLocked
                        ? 'Past ${cutoff['cutoffTime']} IST cutoff — tomorrow (${cutoff['tomorrowStr']}) is locked. Any skip/change applies from ${cutoff['dayAfterTomorrowStr']}.'
                        : 'Order cutoff at ${cutoff['cutoffTime']} IST (${cutoff['minutesUntilCutoff']} min left) to edit tomorrow (${cutoff['tomorrowStr']}).',
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                      color: isLocked ? const Color(0xFF9B1C1C) : const Color(0xFF146C43),
                    ),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),

          // Tomorrow's Delivery Preview + Add-On shortcut
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Expanded(
                        child: Text("Tomorrow's Delivery (${cutoff['tomorrowStr']})",
                            style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
                      ),
                      TextButton.icon(
                        onPressed: onGoToCatalogue,
                        icon: const Icon(Icons.add_circle_outline, size: 18),
                        label: const Text('Add-on'),
                      ),
                    ],
                  ),
                  if (tomorrowItems.isEmpty)
                    const Text('No items scheduled for tomorrow.', style: TextStyle(color: Colors.grey))
                  else
                    ...tomorrowItems.map((item) => Padding(
                          padding: const EdgeInsets.symmetric(vertical: 4),
                          child: Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              Expanded(
                                child: Text('${item['emoji'] ?? '🥛'} ${item['quantity']}x ${item['name']} (${item['unit']})'),
                              ),
                              const SizedBox(width: 8),
                              Row(
                                children: [
                                  if ((item['discountPaise'] ?? 0) > 0)
                                    Padding(
                                      padding: const EdgeInsets.only(right: 6),
                                      child: Text(
                                        'Saved ${formatInr(item['discountPaise'])}',
                                        style: const TextStyle(color: Color(0xFF146C43), fontSize: 11, fontWeight: FontWeight.w700),
                                      ),
                                    ),
                                  Text(formatInr(item['lineTotalPaise']),
                                      style: const TextStyle(fontWeight: FontWeight.w700)),
                                ],
                              ),
                            ],
                          ),
                        )),
                  const Divider(height: 18),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Expanded(
                        child: Text('Instructions: ${user['delivery_instructions'] ?? 'Leave at door'}',
                            style: const TextStyle(fontSize: 12.5, color: Color(0xFF5D7066))),
                      ),
                      TextButton(
                        onPressed: () => _editInstructions(context, user['delivery_instructions'] ?? ''),
                        child: const Text('Edit'),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 14),

          // Active Subscriptions
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text('My Subscriptions (${subs.length})', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
              TextButton(onPressed: onGoToCatalogue, child: const Text('+ New Subscription')),
            ],
          ),
          if (subs.isEmpty)
            Card(
              child: Padding(
                padding: const EdgeInsets.all(20),
                child: Column(
                  children: [
                    const Text('No active subscriptions yet!', style: TextStyle(fontWeight: FontWeight.w700)),
                    const SizedBox(height: 6),
                    const Text('Start a daily milk subscription and get your first 7 days at ₹1/day!'),
                    const SizedBox(height: 12),
                    FilledButton(onPressed: onGoToCatalogue, child: const Text('Browse Dairy Catalogue')),
                  ],
                ),
              ),
            )
          else
            ...subs.map((sub) {
              final isSkipped = skippedSubIds.contains(sub['id']);
              final isPaused = sub['pause_start'] != null && sub['pause_end'] != null;
              return Card(
                margin: const EdgeInsets.only(bottom: 10),
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Text(sub['emoji'] ?? '🥛', style: const TextStyle(fontSize: 28)),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text('${sub['product_name']} (${sub['product_unit']})',
                                    style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
                                Text(
                                  '${formatInr(sub['price_paise'])}/unit • ${formatFrequency(sub['frequency'], null)}',
                                  style: const TextStyle(color: Color(0xFF5D7066), fontSize: 12.5),
                                ),
                              ],
                            ),
                          ),
                          // Quantity stepper
                          Row(
                            children: [
                              IconButton(
                                onPressed: () => _changeQuantity(context, sub, (sub['quantity'] as int) - 1),
                                icon: const Icon(Icons.remove_circle_outline),
                              ),
                              Text('${sub['quantity']}', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
                              IconButton(
                                onPressed: () => _changeQuantity(context, sub, (sub['quantity'] as int) + 1),
                                icon: const Icon(Icons.add_circle_outline),
                              ),
                            ],
                          ),
                        ],
                      ),
                      if (isPaused)
                        Padding(
                          padding: const EdgeInsets.only(top: 6),
                          child: Chip(
                            label: Text('Paused ${sub['pause_start']} → ${sub['pause_end']}'),
                            onDeleted: () => _clearPause(context, sub['id']),
                          ),
                        ),
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 8,
                        children: [
                          OutlinedButton.icon(
                            onPressed: isSkipped ? null : () => _skipTomorrow(context, sub['id']),
                            icon: const Icon(Icons.skip_next, size: 18),
                            label: Text(
                              isSkipped
                                  ? 'Skipped (${cutoff['tomorrowStr']})'
                                  : isLocked
                                      ? 'Skip ${cutoff['dayAfterTomorrowStr']}'
                                      : 'Skip Tomorrow',
                            ),
                          ),
                          OutlinedButton.icon(
                            onPressed: () => _pauseVacation(context, sub),
                            icon: const Icon(Icons.beach_access, size: 18),
                            label: const Text('Vacation Pause'),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              );
            }),

          // Today's delivery status
          if (todayDelivery != null) ...[
            const SizedBox(height: 10),
            const Text("Today's Morning Delivery", style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
            const SizedBox(height: 6),
            Card(
              child: ListTile(
                leading: Icon(
                  todayDelivery['status'] == 'DELIVERED'
                      ? Icons.check_circle
                      : todayDelivery['status'] == 'NOT_DELIVERED'
                          ? Icons.cancel
                          : Icons.local_shipping,
                  color: todayDelivery['status'] == 'DELIVERED'
                      ? Colors.green
                      : todayDelivery['status'] == 'NOT_DELIVERED'
                          ? Colors.red
                          : Colors.orange,
                ),
                title: Text('Status: ${friendlyReason(todayDelivery['status'])}'),
                subtitle: Text(
                  todayDelivery['not_delivered_reason'] != null
                      ? 'Reason: ${friendlyReason(todayDelivery['not_delivered_reason'])}'
                      : 'Total: ${formatInr(todayDelivery['total_amount_paise'])}',
                ),
              ),
            ),
          ],

          // Active Offers
          if (offers.isNotEmpty) ...[
            const SizedBox(height: 14),
            const Text('Active Offers', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
            const SizedBox(height: 8),
            ...offers.map((o) => Card(
                  color: const Color(0xFFF0FBF4),
                  margin: const EdgeInsets.only(bottom: 8),
                  child: ListTile(
                    leading: const Text('🎁', style: TextStyle(fontSize: 24)),
                    title: Text(o['title'] ?? '', style: const TextStyle(fontWeight: FontWeight.w700)),
                    subtitle: Text(o['description'] ?? ''),
                  ),
                )),
          ],
        ],
      ),
    );
  }
}
