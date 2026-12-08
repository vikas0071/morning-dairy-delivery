import 'dart:io';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:provider/provider.dart';
import 'package:razorpay_flutter/razorpay_flutter.dart';
import '../../core/formatters.dart';
import '../../state/app_state.dart';

class ConsumerWalletTab extends StatefulWidget {
  final Map<String, dynamic>? homeData;
  final Future<void> Function() onRefreshHome;

  const ConsumerWalletTab({
    super.key,
    required this.homeData,
    required this.onRefreshHome,
  });

  @override
  State<ConsumerWalletTab> createState() => _ConsumerWalletTabState();
}

class _ConsumerWalletTabState extends State<ConsumerWalletTab> {
  Map<String, dynamic>? _walletData;
  bool _loading = true;
  late Razorpay _razorpay;
  String? _pendingOrderId;
  String _pendingMethod = 'UPI';

  @override
  void initState() {
    super.initState();
    _razorpay = Razorpay();
    _razorpay.on(Razorpay.EVENT_PAYMENT_SUCCESS, _handleRazorpaySuccess);
    _razorpay.on(Razorpay.EVENT_PAYMENT_ERROR, _handleRazorpayError);
    _loadWallet();
  }

  @override
  void dispose() {
    _razorpay.clear();
    super.dispose();
  }

  Future<void> _loadWallet() async {
    setState(() => _loading = true);
    try {
      final data = await context.read<AppState>().api.get('/api/wallet');
      if (mounted) setState(() => _walletData = data);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _handleRazorpaySuccess(PaymentSuccessResponse response) async {
    if (_pendingOrderId == null) return;
    try {
      final res = await context.read<AppState>().api.post('/api/wallet/recharge/verify', {
        'razorpayOrderId': response.orderId ?? _pendingOrderId,
        'razorpayPaymentId': response.paymentId,
        'razorpaySignature': response.signature,
        'method': _pendingMethod,
      });
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'Recharged ${formatInr(res['creditedPaise'])}${(res['bonusPaise'] ?? 0) > 0 ? ' + ${formatInr(res['bonusPaise'])} bonus!' : '!'}',
          ),
        ),
      );
      await _loadWallet();
      await widget.onRefreshHome();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
    }
  }

  void _handleRazorpayError(PaymentFailureResponse response) {
    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Payment cancelled/failed: ${response.message ?? response.code}')),
      );
    }
  }

  void _openRechargeSheet() {
    final amountCtrl = TextEditingController(text: '2000');
    String method = 'UPI';
    Map<String, dynamic>? preview;
    bool busy = false;

    Future<void> fetchPreview(StateSetter setModalState) async {
      final rupees = double.tryParse(amountCtrl.text) ?? 0;
      if (rupees < 10) {
        setModalState(() => preview = null);
        return;
      }
      try {
        final p = await context
            .read<AppState>()
            .api
            .get('/api/wallet/recharge/preview?amountPaise=${(rupees * 100).round()}');
        setModalState(() => preview = p);
      } catch (_) {}
    }

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModalState) {
          if (preview == null && amountCtrl.text == '2000') {
            Future.microtask(() => fetchPreview(setModalState));
          }
          return Padding(
            padding: EdgeInsets.only(
              left: 20,
              right: 20,
              top: 20,
              bottom: MediaQuery.of(ctx).viewInsets.bottom + 20,
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Text('Recharge Wallet (Razorpay Test Mode)',
                    style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
                const SizedBox(height: 12),
                Wrap(
                  spacing: 8,
                  children: [500, 1000, 2000, 3000].map((amt) {
                    return ActionChip(
                      label: Text('₹$amt'),
                      onPressed: () {
                        amountCtrl.text = '$amt';
                        fetchPreview(setModalState);
                      },
                    );
                  }).toList(),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: amountCtrl,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(labelText: 'Amount (₹)', prefixText: '₹ '),
                  onChanged: (_) => fetchPreview(setModalState),
                ),
                const SizedBox(height: 10),
                SegmentedButton<String>(
                  segments: const [
                    ButtonSegment(value: 'UPI', label: Text('UPI (Test)')),
                    ButtonSegment(value: 'CARD', label: Text('Card (Test)')),
                  ],
                  selected: {method},
                  onSelectionChanged: (s) => setModalState(() => method = s.first),
                ),
                if (preview != null && (preview!['bonusPaise'] ?? 0) > 0) ...[
                  const SizedBox(height: 12),
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: const Color(0xFFE6F4EC),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Text(
                      '🎉 ${preview!['message']} Total credit: ${formatInr(preview!['totalCreditPaise'])}',
                      style: const TextStyle(fontWeight: FontWeight.w700, color: Color(0xFF146C43)),
                    ),
                  ),
                ],
                const SizedBox(height: 16),
                FilledButton(
                  onPressed: busy
                      ? null
                      : () async {
                          final rupees = double.tryParse(amountCtrl.text) ?? 0;
                          if (rupees < 10) return;
                          setModalState(() => busy = true);
                          try {
                            final order = await context.read<AppState>().api.post('/api/wallet/recharge/create-order', {
                              'amountPaise': (rupees * 100).round(),
                              'method': method,
                            });
                            _pendingOrderId = order['orderId'];
                            _pendingMethod = method;
                            if (ctx.mounted) Navigator.pop(ctx);

                            if (order['mode'] == 'RAZORPAY_TEST' && order['keyId'] != null) {
                              if (!mounted) return;
                              final user = context.read<AppState>().user;
                              _razorpay.open({
                                'key': order['keyId'],
                                'amount': order['amountPaise'],
                                'order_id': order['orderId'],
                                'name': 'Morning Dairy',
                                'description': 'Prepaid Wallet Recharge',
                                'prefill': {'contact': user?['phone'] ?? ''},
                              });
                            } else {
                              if (mounted) _showSimulatedRazorpaySheet(order, method);
                            }
                          } catch (e) {
                            setModalState(() => busy = false);
                            if (ctx.mounted) {
                              ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text(e.toString())));
                            }
                          }
                        },
                  child: Text(busy ? 'Creating Order...' : 'Proceed to Razorpay Test Checkout'),
                ),
              ],
            ),
          );
        },
      ),
    );
  }

  void _showSimulatedRazorpaySheet(Map<String, dynamic> order, String method) {
    final testDetailCtrl = TextEditingController(
      text: method == 'UPI' ? 'success@razorpay' : '4111 1111 1111 1111',
    );
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Razorpay Test Checkout'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Order: ${order['orderId']}', style: const TextStyle(fontSize: 12, color: Colors.grey)),
            const SizedBox(height: 6),
            Text('Pay ${formatInr(order['amountPaise'])} via $method',
                style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
            if ((order['bonusPaise'] ?? 0) > 0)
              Text('Bonus Offer: +${formatInr(order['bonusPaise'])}',
                  style: const TextStyle(color: Color(0xFF146C43), fontWeight: FontWeight.w700)),
            const SizedBox(height: 12),
            TextField(
              controller: testDetailCtrl,
              decoration: InputDecoration(
                labelText: method == 'UPI' ? 'Razorpay Test UPI ID' : 'Razorpay Test Card',
              ),
            ),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Fail / Cancel')),
          FilledButton(
            onPressed: () async {
              Navigator.pop(ctx);
              final fakePayId = 'pay_test_${DateTime.now().millisecondsSinceEpoch}';
              final res = await context.read<AppState>().api.post('/api/wallet/recharge/verify', {
                'razorpayOrderId': order['orderId'],
                'razorpayPaymentId': fakePayId,
                'razorpaySignature': 'sim_sig',
                'method': method,
              });
              if (!mounted) return;
              ScaffoldMessenger.of(context).showSnackBar(
                SnackBar(
                  content: Text(
                    'Success! Credited ${formatInr(res['creditedPaise'])}${(res['bonusPaise'] ?? 0) > 0 ? ' + ${formatInr(res['bonusPaise'])} offer bonus!' : ''}',
                  ),
                ),
              );
              await _loadWallet();
              await widget.onRefreshHome();
            },
            child: const Text('Simulate Success'),
          ),
        ],
      ),
    );
  }

  void _openComplaintDialog() {
    String category = 'SPOILT';
    final descCtrl = TextEditingController();
    File? pickedPhoto;

    showDialog(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDState) => AlertDialog(
          title: const Text('Raise Quality / Delivery Issue'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                DropdownButtonFormField<String>(
                  initialValue: category,
                  decoration: const InputDecoration(labelText: 'Issue Type'),
                  items: const [
                    DropdownMenuItem(value: 'SPOILT', child: Text('Spoilt Milk/Curd')),
                    DropdownMenuItem(value: 'LEAKED', child: Text('Leaked Packet/Bottle')),
                    DropdownMenuItem(value: 'MISSED_DELIVERY', child: Text('Missed Delivery')),
                    DropdownMenuItem(value: 'OTHER', child: Text('Other')),
                  ],
                  onChanged: (v) => category = v ?? 'SPOILT',
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: descCtrl,
                  maxLines: 3,
                  decoration: const InputDecoration(labelText: 'Describe the issue'),
                ),
                const SizedBox(height: 10),
                OutlinedButton.icon(
                  onPressed: () async {
                    final img = await ImagePicker().pickImage(source: ImageSource.gallery, imageQuality: 70);
                    if (img != null) setDState(() => pickedPhoto = File(img.path));
                  },
                  icon: const Icon(Icons.photo_camera),
                  label: Text(pickedPhoto == null ? 'Attach Photo (Optional)' : 'Photo Attached ✓'),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
            FilledButton(
              onPressed: () async {
                if (descCtrl.text.trim().isEmpty) return;
                String? photoUrl;
                final api = context.read<AppState>().api;
                if (pickedPhoto != null) {
                  try {
                    photoUrl = await api.uploadFile(pickedPhoto!);
                  } catch (_) {}
                }
                await api.post('/api/complaints', {
                  'category': category,
                  'description': descCtrl.text.trim(),
                  'photoUrl': ?photoUrl,
                });
                if (ctx.mounted) Navigator.pop(ctx);
                if (mounted) {
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(content: Text('Complaint submitted. Our team will review shortly.')),
                  );
                }
              },
              child: const Text('Submit'),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (_loading && _walletData == null) return const Center(child: CircularProgressIndicator());
    final cov = _walletData?['coverage'] as Map<String, dynamic>? ?? {};
    final stmt = _walletData?['statement'] as Map<String, dynamic>? ?? {};
    final txs = List<Map<String, dynamic>>.from(_walletData?['transactions'] ?? []);
    final milestones = List<Map<String, dynamic>>.from(widget.homeData?['gamification']?['milestones'] ?? []);
    final referralCode = widget.homeData?['gamification']?['referralCode'];

    return RefreshIndicator(
      onRefresh: () async {
        await _loadWallet();
        await widget.onRefreshHome();
      },
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Card(
            color: const Color(0xFF14221B),
            child: Padding(
              padding: const EdgeInsets.all(18),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('Prepaid Wallet Balance', style: TextStyle(color: Colors.white70)),
                  const SizedBox(height: 4),
                  Text(formatInr(cov['balancePaise'] ?? 0, decimals: true),
                      style: const TextStyle(color: Colors.white, fontSize: 30, fontWeight: FontWeight.w800)),
                  const SizedBox(height: 6),
                  Text(
                    cov['estimatedDaysCovered'] != null
                        ? 'Covers ~${cov['estimatedDaysCovered']} days of active subscriptions'
                        : 'Add a subscription to estimate daily spend',
                    style: const TextStyle(color: Colors.white70, fontSize: 12.5),
                  ),
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      Expanded(
                        child: FilledButton.icon(
                          onPressed: _openRechargeSheet,
                          icon: const Icon(Icons.add),
                          label: const Text('Recharge via Razorpay'),
                        ),
                      ),
                      const SizedBox(width: 8),
                      OutlinedButton.icon(
                        style: OutlinedButton.styleFrom(foregroundColor: Colors.white),
                        onPressed: _openComplaintDialog,
                        icon: const Icon(Icons.support_agent, size: 18),
                        label: const Text('Help'),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 12),

          // Monthly Statement Card
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Monthly Statement (${stmt['month'] ?? ''})',
                      style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
                  const SizedBox(height: 10),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      _statCol('Recharges', formatInr(stmt['totalCreditsPaise'] ?? 0), Colors.green),
                      _statCol('Spent', formatInr(stmt['totalDebitsPaise'] ?? 0), Colors.red),
                      _statCol('Offers', formatInr(stmt['totalOffersPaise'] ?? 0), Colors.teal),
                      _statCol('Refunds', formatInr(stmt['totalRefundsPaise'] ?? 0), Colors.blue),
                    ],
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 12),

          // Milestones & Badges
          if (milestones.isNotEmpty) ...[
            const Text('Streak Badges & Milestones', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
            const SizedBox(height: 6),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: milestones.map((m) {
                final earned = m['earned'] == true;
                return Chip(
                  avatar: Icon(earned ? Icons.emoji_events : Icons.lock_outline,
                      size: 18, color: earned ? Colors.amber[800] : Colors.grey),
                  label: Text('${m['badgeName']} (+${formatInr(m['rewardValuePaise'])})'),
                  backgroundColor: earned ? const Color(0xFFFEF3C7) : null,
                );
              }).toList(),
            ),
            if (referralCode != null)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text('Share referral code $referralCode — ₹50 each after friend\'s first paid delivery!',
                    style: const TextStyle(fontSize: 12, color: Color(0xFF146C43), fontWeight: FontWeight.w600)),
              ),
            const SizedBox(height: 14),
          ],

          const Text('Wallet Ledger', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
          const SizedBox(height: 6),
          if (txs.isEmpty)
            const Card(child: Padding(padding: EdgeInsets.all(16), child: Text('No transactions yet.')))
          else
            ...txs.map((tx) {
              final isDebit = tx['type'] == 'DEBIT' || tx['type'] == 'ADMIN_DEBIT';
              return Card(
                margin: const EdgeInsets.only(bottom: 8),
                child: ListTile(
                  leading: CircleAvatar(
                    backgroundColor: isDebit ? const Color(0xFFFFE8E8) : const Color(0xFFE6F4EC),
                    child: Icon(
                      tx['type'] == 'OFFER'
                          ? Icons.card_giftcard
                          : isDebit
                              ? Icons.arrow_upward
                              : Icons.arrow_downward,
                      color: isDebit ? Colors.red : const Color(0xFF146C43),
                      size: 18,
                    ),
                  ),
                  title: Text(tx['title'] ?? '', style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14)),
                  subtitle: Text('${tx['type']} • ${(tx['description'] ?? tx['created_at'] ?? '').toString()}',
                      maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 11.5)),
                  trailing: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      Text(
                        '${isDebit ? '-' : '+'}${formatInr(tx['amount_paise'])}',
                        style: TextStyle(
                          fontWeight: FontWeight.w800,
                          color: isDebit ? Colors.red : const Color(0xFF146C43),
                        ),
                      ),
                      Text('Bal ${formatInr(tx['balance_after_paise'])}',
                          style: const TextStyle(fontSize: 10.5, color: Colors.grey)),
                    ],
                  ),
                ),
              );
            }),
        ],
      ),
    );
  }

  Widget _statCol(String label, String val, Color color) => Column(
        children: [
          Text(label, style: const TextStyle(fontSize: 11.5, color: Colors.grey)),
          const SizedBox(height: 2),
          Text(val, style: TextStyle(fontWeight: FontWeight.w800, color: color, fontSize: 14)),
        ],
      );
}
