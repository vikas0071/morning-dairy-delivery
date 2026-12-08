import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../../state/app_state.dart';
import 'consumer_calendar_tab.dart';
import 'consumer_catalogue_tab.dart';
import 'consumer_home_tab.dart';
import 'consumer_wallet_tab.dart';

class ConsumerShell extends StatefulWidget {
  const ConsumerShell({super.key});

  @override
  State<ConsumerShell> createState() => _ConsumerShellState();
}

class _ConsumerShellState extends State<ConsumerShell> {
  int _index = 0;
  Map<String, dynamic>? _homeData;
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _loadHome();
  }

  Future<void> _loadHome() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final api = context.read<AppState>().api;
      final data = await api.get('/api/consumer/home');
      if (mounted) {
        setState(() => _homeData = data);
      }
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _showNotifications() async {
    final notifs = List<Map<String, dynamic>>.from(_homeData?['notifications'] ?? []);
    if (!mounted) return;
    showModalBottomSheet(
      context: context,
      builder: (ctx) => Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('Notifications', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
            const SizedBox(height: 12),
            if (notifs.isEmpty)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 20),
                child: Text('No notifications yet.'),
              )
            else
              Flexible(
                child: ListView.separated(
                  shrinkWrap: true,
                  itemCount: notifs.length,
                  separatorBuilder: (_, _) => const Divider(),
                  itemBuilder: (_, i) {
                    final n = notifs[i];
                    return ListTile(
                      contentPadding: EdgeInsets.zero,
                      leading: Icon(
                        n['type'] == 'DELIVERED'
                            ? Icons.check_circle
                            : n['type'] == 'MILESTONE'
                                ? Icons.emoji_events
                                : Icons.notifications,
                        color: const Color(0xFF146C43),
                      ),
                      title: Text(n['title'] ?? '', style: const TextStyle(fontWeight: FontWeight.w600)),
                      subtitle: Text(n['body'] ?? ''),
                    );
                  },
                ),
              ),
          ],
        ),
      ),
    );
    try {
      await context.read<AppState>().api.post('/api/notifications/mark-read');
    } catch (_) {}
  }

  @override
  Widget build(BuildContext context) {
    final user = context.watch<AppState>().user;
    final notifs = List<Map<String, dynamic>>.from(_homeData?['notifications'] ?? []);
    final unread = notifs.where((n) => n['is_read'] == 0).length;

    final tabs = [
      ConsumerHomeTab(
        homeData: _homeData,
        loading: _loading,
        error: _error,
        onRefresh: _loadHome,
        onGoToCatalogue: () => setState(() => _index = 1),
        onGoToWallet: () => setState(() => _index = 3),
      ),
      ConsumerCatalogueTab(
        cutoff: _homeData?['cutoff'],
        offers: List<Map<String, dynamic>>.from(_homeData?['offers'] ?? []),
        onSubscribed: () {
          _loadHome();
          setState(() => _index = 0);
        },
      ),
      const ConsumerCalendarTab(),
      ConsumerWalletTab(
        homeData: _homeData,
        onRefreshHome: _loadHome,
      ),
    ];

    return Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Hi, ${user?['name'] ?? 'Customer'}', style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700)),
            Text(user?['address'] ?? 'Bengaluru', style: const TextStyle(fontSize: 11, color: Colors.grey)),
          ],
        ),
        actions: [
          Stack(
            children: [
              IconButton(onPressed: _showNotifications, icon: const Icon(Icons.notifications_outlined)),
              if (unread > 0)
                Positioned(
                  right: 8,
                  top: 8,
                  child: CircleAvatar(
                    radius: 8,
                    backgroundColor: Colors.red,
                    child: Text('$unread', style: const TextStyle(fontSize: 10, color: Colors.white)),
                  ),
                ),
            ],
          ),
          IconButton(
            tooltip: 'Sign out',
            onPressed: () => context.read<AppState>().logout(),
            icon: const Icon(Icons.logout),
          ),
        ],
      ),
      body: tabs[_index],
      bottomNavigationBar: NavigationBar(
        selectedIndex: _index,
        onDestinationSelected: (v) {
          setState(() => _index = v);
          if (v == 0 || v == 3) _loadHome();
        },
        destinations: const [
          NavigationDestination(icon: Icon(Icons.home_outlined), selectedIcon: Icon(Icons.home), label: 'Home'),
          NavigationDestination(icon: Icon(Icons.storefront_outlined), selectedIcon: Icon(Icons.storefront), label: 'Catalogue'),
          NavigationDestination(icon: Icon(Icons.calendar_month_outlined), selectedIcon: Icon(Icons.calendar_month), label: 'Calendar'),
          NavigationDestination(icon: Icon(Icons.account_balance_wallet_outlined), selectedIcon: Icon(Icons.account_balance_wallet), label: 'Wallet'),
        ],
      ),
    );
  }
}
