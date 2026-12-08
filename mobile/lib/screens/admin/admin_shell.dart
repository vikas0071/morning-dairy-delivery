import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import '../../core/formatters.dart';
import '../../state/app_state.dart';

class AdminShell extends StatefulWidget {
  const AdminShell({super.key});

  @override
  State<AdminShell> createState() => _AdminShellState();
}

class _AdminShellState extends State<AdminShell> {
  int _tabIndex = 0;
  bool _loading = true;
  Map<String, dynamic>? _dashboard;
  Map<String, dynamic>? _demand;
  List<Map<String, dynamic>> _products = [];
  List<Map<String, dynamic>> _customers = [];
  List<Map<String, dynamic>> _riders = [];
  List<Map<String, dynamic>> _offers = [];
  List<Map<String, dynamic>> _complaints = [];
  Map<String, dynamic>? _settings;

  @override
  void initState() {
    super.initState();
    _loadAll();
  }

  Future<void> _loadAll() async {
    setState(() => _loading = true);
    final api = context.read<AppState>().api;
    try {
      final results = await Future.wait([
        api.get('/api/admin/dashboard'),
        api.get('/api/admin/demand'),
        api.get('/api/products?all=true'),
        api.get('/api/admin/customers'),
        api.get('/api/admin/riders'),
        api.get('/api/admin/offers'),
        api.get('/api/complaints'),
        api.get('/api/admin/settings'),
      ]);
      if (!mounted) return;
      setState(() {
        _dashboard = results[0];
        _demand = results[1];
        _products = List<Map<String, dynamic>>.from(results[2]['products'] ?? []);
        _customers = List<Map<String, dynamic>>.from(results[3]['customers'] ?? []);
        _riders = List<Map<String, dynamic>>.from(results[4]['riders'] ?? []);
        _offers = List<Map<String, dynamic>>.from(results[5]['offers'] ?? []);
        _complaints = List<Map<String, dynamic>>.from(results[6]['complaints'] ?? []);
        _settings = results[7]['settings'];
      });
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _exportCsv() async {
    final csv = await context.read<AppState>().api.getText('/api/admin/demand/csv');
    await Clipboard.setData(ClipboardData(text: csv));
    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Demand sheet CSV copied to clipboard!')),
      );
    }
  }

  Future<void> _openWalletAdjustment(Map<String, dynamic> cust) async {
    String type = 'CREDIT';
    final amtCtrl = TextEditingController(text: '100');
    final reasonCtrl = TextEditingController();

    await showDialog(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDState) => AlertDialog(
          title: Text('Wallet: ${cust['name']}'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text('Current: ${formatInr(cust['wallet_balance_paise'])}'),
              const SizedBox(height: 10),
              SegmentedButton<String>(
                segments: const [
                  ButtonSegment(value: 'CREDIT', label: Text('+ Credit')),
                  ButtonSegment(value: 'DEBIT', label: Text('- Debit')),
                ],
                selected: {type},
                onSelectionChanged: (s) => setDState(() => type = s.first),
              ),
              const SizedBox(height: 10),
              TextField(controller: amtCtrl, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Amount (₹)')),
              const SizedBox(height: 10),
              TextField(controller: reasonCtrl, decoration: const InputDecoration(labelText: 'Reason (Required)')),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
            FilledButton(
              onPressed: () async {
                if (reasonCtrl.text.trim().isEmpty) return;
                try {
                  await context.read<AppState>().api.post('/api/admin/customers/${cust['id']}/wallet', {
                    'type': type,
                    'amountPaise': ((double.tryParse(amtCtrl.text) ?? 0) * 100).round(),
                    'reason': reasonCtrl.text.trim(),
                  });
                  if (ctx.mounted) Navigator.pop(ctx);
                  await _loadAll();
                } catch (e) {
                  if (ctx.mounted) ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text(e.toString())));
                }
              },
              child: const Text('Apply'),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _openAddProduct() async {
    final nameCtrl = TextEditingController();
    final unitCtrl = TextEditingController(text: '500 ml');
    final priceCtrl = TextEditingController(text: '60');
    String cat = 'MILK';

    await showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Add Product'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(controller: nameCtrl, decoration: const InputDecoration(labelText: 'Name')),
            const SizedBox(height: 8),
            TextField(controller: unitCtrl, decoration: const InputDecoration(labelText: 'Unit')),
            const SizedBox(height: 8),
            TextField(controller: priceCtrl, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Price (₹)')),
            const SizedBox(height: 8),
            DropdownButtonFormField<String>(
              initialValue: cat,
              items: const ['MILK', 'CURD', 'PANEER', 'GHEE', 'BUTTER', 'OTHER']
                  .map((c) => DropdownMenuItem(value: c, child: Text(c)))
                  .toList(),
              onChanged: (v) => cat = v ?? 'MILK',
            ),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          FilledButton(
            onPressed: () async {
              await context.read<AppState>().api.post('/api/admin/products', {
                'name': nameCtrl.text.trim(),
                'unit': unitCtrl.text.trim(),
                'category': cat,
                'pricePaise': ((double.tryParse(priceCtrl.text) ?? 0) * 100).round(),
              });
              if (ctx.mounted) Navigator.pop(ctx);
              await _loadAll();
            },
            child: const Text('Create'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Admin Operations', style: TextStyle(fontWeight: FontWeight.w800)),
        actions: [
          IconButton(onPressed: _loadAll, icon: const Icon(Icons.refresh)),
          IconButton(onPressed: () => context.read<AppState>().logout(), icon: const Icon(Icons.logout)),
        ],
      ),
      body: _loading && _dashboard == null
          ? const Center(child: CircularProgressIndicator())
          : IndexedStack(
              index: _tabIndex,
              children: [
                _buildOverviewAndDemand(),
                _buildProductsAndOffers(),
                _buildCustomersAndRiders(),
                _buildComplaintsAndSettings(),
              ],
            ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tabIndex,
        onDestinationSelected: (v) => setState(() => _tabIndex = v),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.analytics), label: 'Demand'),
          NavigationDestination(icon: Icon(Icons.inventory_2), label: 'Catalog'),
          NavigationDestination(icon: Icon(Icons.people), label: 'Routes'),
          NavigationDestination(icon: Icon(Icons.settings), label: 'Ops'),
        ],
      ),
    );
  }

  Widget _buildOverviewAndDemand() {
    final totals = _dashboard?['todayTotals'] as Map<String, dynamic>? ?? {};
    final routes = List<Map<String, dynamic>>.from(_dashboard?['routeStats'] ?? []);
    final demandProducts = List<Map<String, dynamic>>.from(_demand?['products'] ?? []);
    final isLocked = _demand?['isLocked'] == true;

    return RefreshIndicator(
      onRefresh: _loadAll,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Container(
            padding: const EdgeInsets.all(18),
            decoration: BoxDecoration(
              gradient: const LinearGradient(colors: [Color(0xFF146C43), Color(0xFF1D8A56)]),
              borderRadius: BorderRadius.circular(18),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text("Today's Fulfillment Rate", style: TextStyle(color: Colors.white70)),
                Text('${totals['fulfillmentRatePct'] ?? 100}%',
                    style: const TextStyle(color: Colors.white, fontSize: 32, fontWeight: FontWeight.w800)),
                Text(
                  'Delivered ${totals['delivered'] ?? 0} • Pending ${totals['pending'] ?? 0} • Missed ${totals['notDelivered'] ?? 0} • Rev ${formatInr(totals['revenuePaise'] ?? 0)}',
                  style: const TextStyle(color: Colors.white70, fontSize: 12.5),
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),
          const Text("Today's Routes", style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
          const SizedBox(height: 6),
          ...routes.map((r) => Card(
                margin: const EdgeInsets.only(bottom: 8),
                child: ListTile(
                  title: Text(r['rider_name'] ?? '', style: const TextStyle(fontWeight: FontWeight.w700)),
                  subtitle: Text('Delivered: ${r['delivered_count']} • Pending: ${r['pending_count']} • Missed: ${r['not_delivered_count']}'),
                  trailing: Text(formatInr(r['revenue_paise'] ?? 0), style: const TextStyle(fontWeight: FontWeight.w700)),
                ),
              )),
          const SizedBox(height: 14),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Text("Tomorrow's Demand (${_demand?['date'] ?? ''})",
                    style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
              ),
              TextButton.icon(onPressed: _exportCsv, icon: const Icon(Icons.copy, size: 16), label: const Text('Copy CSV')),
            ],
          ),
          Text(
            isLocked ? 'LOCKED after cutoff — ready for packing' : 'LIVE — updates as customers skip or subscribe',
            style: TextStyle(color: isLocked ? Colors.red : const Color(0xFF146C43), fontWeight: FontWeight.w600, fontSize: 12),
          ),
          const SizedBox(height: 8),
          ...demandProducts.map((p) => Card(
                margin: const EdgeInsets.only(bottom: 8),
                child: ListTile(
                  leading: Text(p['emoji'] ?? '🥛', style: const TextStyle(fontSize: 24)),
                  title: Text('${p['name']} (${p['unit']})', style: const TextStyle(fontWeight: FontWeight.w700)),
                  subtitle: Text('Sub: ${p['subscriptionUnits']} • Add-on: ${p['addonUnits']}'),
                  trailing: Text('${p['totalQuantity']} units',
                      style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: Color(0xFF146C43))),
                ),
              )),
        ],
      ),
    );
  }

  Widget _buildProductsAndOffers() {
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Expanded(
              child: Text('Products (${_products.length})', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
            ),
            FilledButton.tonalIcon(onPressed: _openAddProduct, icon: const Icon(Icons.add), label: const Text('Add')),
          ],
        ),
        const SizedBox(height: 8),
        ..._products.map((p) => Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: SwitchListTile(
                secondary: Text(p['emoji'] ?? '🥛', style: const TextStyle(fontSize: 24)),
                title: Text('${p['name']} (${p['unit']})'),
                subtitle: Text(formatInr(p['price_paise'])),
                value: p['is_active'] == 1,
                onChanged: (v) async {
                  await context.read<AppState>().api.patch('/api/admin/products/${p['id']}', {'isActive': v});
                  await _loadAll();
                },
              ),
            )),
        const SizedBox(height: 16),
        Text('Offers (${_offers.length})', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
        const SizedBox(height: 8),
        ..._offers.map((o) => Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: SwitchListTile(
                title: Text(o['title'] ?? '', style: const TextStyle(fontWeight: FontWeight.w700)),
                subtitle: Text('Uses: ${o['total_uses']} (${o['unique_customers']} users) • Discount: ${formatInr(o['total_discount_paise'])}'),
                value: o['is_active'] == 1,
                onChanged: (v) async {
                  await context.read<AppState>().api.patch('/api/admin/offers/${o['id']}', {'isActive': v});
                  await _loadAll();
                },
              ),
            )),
      ],
    );
  }

  Widget _buildCustomersAndRiders() {
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text('Riders (${_riders.length})', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
        const SizedBox(height: 6),
        ..._riders.map((r) => Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: ListTile(
                leading: const Icon(Icons.delivery_dining, color: Color(0xFF146C43)),
                title: Text(r['name'] ?? '', style: const TextStyle(fontWeight: FontWeight.w700)),
                subtitle: Text('${r['assignedCustomersCount']} customers • Today: ${r['todayStats']['delivered']}/${r['todayStats']['total']}'),
              ),
            )),
        const SizedBox(height: 14),
        Text('Customers (${_customers.length})', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
        const SizedBox(height: 6),
        ..._customers.map((c) => Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: ListTile(
                title: Text('${c['name']} (🔥 ${c['streak_count']}d)', style: const TextStyle(fontWeight: FontWeight.w700)),
                subtitle: Text('${c['phone']} • Bal: ${formatInr(c['wallet_balance_paise'])}'),
                trailing: TextButton(onPressed: () => _openWalletAdjustment(c), child: const Text('Wallet')),
              ),
            )),
      ],
    );
  }

  Widget _buildComplaintsAndSettings() {
    final cutoffCtrl = TextEditingController(text: _settings?['orderCutoffTime'] ?? '20:00');
    final lockoutCtrl = TextEditingController(text: _settings?['riderLockoutTime'] ?? '07:00');

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        const Text('IST Cutoff & Lockout Settings', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
        const SizedBox(height: 8),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(14),
            child: Column(
              children: [
                TextField(controller: cutoffCtrl, decoration: const InputDecoration(labelText: 'Order Cutoff Time (IST HH:mm)')),
                const SizedBox(height: 10),
                TextField(controller: lockoutCtrl, decoration: const InputDecoration(labelText: 'Rider Lockout Time (IST HH:mm)')),
                const SizedBox(height: 12),
                FilledButton(
                  onPressed: () async {
                    await context.read<AppState>().api.patch('/api/admin/settings', {
                      'orderCutoffTime': cutoffCtrl.text.trim(),
                      'riderLockoutTime': lockoutCtrl.text.trim(),
                    });
                    if (mounted) {
                      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Settings saved!')));
                    }
                    await _loadAll();
                  },
                  child: const Text('Save IST Settings'),
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 16),
        Text('Complaints Queue (${_complaints.length})', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
        const SizedBox(height: 8),
        ..._complaints.map((c) => Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: ListTile(
                title: Text('${c['customer_name']} • ${c['category']}', style: const TextStyle(fontWeight: FontWeight.w700)),
                subtitle: Text('${c['description']} (${c['status']})'),
                trailing: c['status'] == 'OPEN'
                    ? FilledButton.tonal(
                        onPressed: () async {
                          await context.read<AppState>().api.post('/api/admin/complaints/${c['id']}/resolve', {
                            'refundPaise': 6000,
                            'adminNote': 'Refunded ₹60 via Mobile Admin',
                          });
                          await _loadAll();
                        },
                        child: const Text('Refund ₹60'),
                      )
                    : Text(c['refund_paise'] > 0 ? formatInr(c['refund_paise']) : 'Resolved'),
              ),
            )),
      ],
    );
  }
}
