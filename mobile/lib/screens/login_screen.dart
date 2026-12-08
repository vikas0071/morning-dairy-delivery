import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../core/config.dart';
import '../state/app_state.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> with SingleTickerProviderStateMixin {
  late TabController _tabController;
  final _phoneCtrl = TextEditingController(text: '9880000001');
  final _otpCtrl = TextEditingController(text: AppConfig.mockOtp);
  final _nameCtrl = TextEditingController();
  final _addressCtrl = TextEditingController();
  final _referralCtrl = TextEditingController();

  final _adminIdCtrl = TextEditingController(text: 'admin@morningdairy.in');
  final _adminPassCtrl = TextEditingController(text: 'Admin@123');

  bool _otpSent = false;
  bool _loading = false;
  String? _error;
  bool _isNewSignup = false;

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 2, vsync: this);
  }

  @override
  void dispose() {
    _tabController.dispose();
    _phoneCtrl.dispose();
    _otpCtrl.dispose();
    _nameCtrl.dispose();
    _addressCtrl.dispose();
    _referralCtrl.dispose();
    _adminIdCtrl.dispose();
    _adminPassCtrl.dispose();
    super.dispose();
  }

  Future<void> _requestOtp() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final state = context.read<AppState>();
      final res = await state.api.post('/api/auth/request-otp', {'phone': _phoneCtrl.text.trim()});
      setState(() {
        _otpSent = true;
        _isNewSignup = res['existingUser'] != true;
      });
    } catch (e) {
      setState(() => _error = e.toString());
    } finally {
      setState(() => _loading = false);
    }
  }

  Future<void> _verifyOtp() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      await context.read<AppState>().loginWithOtp(
            phone: _phoneCtrl.text,
            otp: _otpCtrl.text,
            name: _isNewSignup ? _nameCtrl.text : null,
            address: _isNewSignup ? _addressCtrl.text : null,
            referralCode: _isNewSignup ? _referralCtrl.text : null,
          );
    } catch (e) {
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _loginAdmin() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      await context.read<AppState>().loginAdmin(
            identifier: _adminIdCtrl.text,
            password: _adminPassCtrl.text,
          );
    } catch (e) {
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _quickDemoLogin({required String phone, bool isAdmin = false}) async {
    if (isAdmin) {
      _tabController.animateTo(1);
      await _loginAdmin();
      return;
    }
    _tabController.animateTo(0);
    _phoneCtrl.text = phone;
    _otpCtrl.text = AppConfig.mockOtp;
    _isNewSignup = false;
    await _verifyOtp();
  }

  void _showServerDialog() {
    final state = context.read<AppState>();
    final ctrl = TextEditingController(text: state.api.baseUrl);
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Backend Server URL'),
        content: TextField(
          controller: ctrl,
          decoration: const InputDecoration(
            labelText: 'API Base URL',
            hintText: 'https://your-hosted-api.onrender.com',
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          FilledButton(
            onPressed: () async {
              await state.setBaseUrl(ctrl.text);
              if (ctx.mounted) Navigator.pop(ctx);
            },
            child: const Text('Save'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final baseUrl = context.watch<AppState>().api.baseUrl;
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 460),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Expanded(
                        child: Row(
                          children: [
                            Container(
                              padding: const EdgeInsets.all(10),
                              decoration: BoxDecoration(
                                color: const Color(0xFFE6F4EC),
                                borderRadius: BorderRadius.circular(14),
                              ),
                              child: const Text('🥛', style: TextStyle(fontSize: 28)),
                            ),
                            const SizedBox(width: 12),
                            const Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text('Morning Dairy', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
                                  Text('Bengaluru • 5:00–7:00 AM Fresh', style: TextStyle(color: Color(0xFF5D7066))),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                      IconButton(
                        tooltip: 'Configure Backend URL',
                        onPressed: _showServerDialog,
                        icon: const Icon(Icons.settings_ethernet),
                      ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Text('Server: $baseUrl', style: const TextStyle(fontSize: 11, color: Colors.grey)),
                  const SizedBox(height: 18),
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(18),
                      child: Column(
                        children: [
                          TabBar(
                            controller: _tabController,
                            tabs: const [
                              Tab(text: 'Phone + OTP'),
                              Tab(text: 'Admin Login'),
                            ],
                          ),
                          const SizedBox(height: 16),
                          SizedBox(
                            height: _isNewSignup ? 360 : 250,
                            child: TabBarView(
                              controller: _tabController,
                              children: [
                                // Phone + OTP
                                Column(
                                  crossAxisAlignment: CrossAxisAlignment.stretch,
                                  children: [
                                    TextField(
                                      controller: _phoneCtrl,
                                      keyboardType: TextInputType.phone,
                                      decoration: const InputDecoration(
                                        labelText: 'Phone Number',
                                        prefixText: '+91 ',
                                      ),
                                    ),
                                    const SizedBox(height: 12),
                                    if (_otpSent) ...[
                                      TextField(
                                        controller: _otpCtrl,
                                        keyboardType: TextInputType.number,
                                        decoration: const InputDecoration(
                                          labelText: 'Mock OTP (use 123456)',
                                        ),
                                      ),
                                      if (_isNewSignup) ...[
                                        const SizedBox(height: 10),
                                        TextField(
                                          controller: _nameCtrl,
                                          decoration: const InputDecoration(labelText: 'Full Name'),
                                        ),
                                        const SizedBox(height: 10),
                                        TextField(
                                          controller: _addressCtrl,
                                          decoration: const InputDecoration(labelText: 'Delivery Address'),
                                        ),
                                      ],
                                      const SizedBox(height: 14),
                                      FilledButton(
                                        onPressed: _loading ? null : _verifyOtp,
                                        child: Text(_loading ? 'Signing in...' : 'Verify OTP & Continue'),
                                      ),
                                    ] else ...[
                                      FilledButton(
                                        onPressed: _loading ? null : _requestOtp,
                                        child: Text(_loading ? 'Sending...' : 'Send OTP (Mock: 123456)'),
                                      ),
                                      const SizedBox(height: 8),
                                      OutlinedButton(
                                        onPressed: _loading ? null : _verifyOtp,
                                        child: const Text('Instant Verify with Mock OTP 123456'),
                                      ),
                                    ],
                                  ],
                                ),
                                // Admin
                                Column(
                                  crossAxisAlignment: CrossAxisAlignment.stretch,
                                  children: [
                                    TextField(
                                      controller: _adminIdCtrl,
                                      decoration: const InputDecoration(labelText: 'Admin Email or Phone'),
                                    ),
                                    const SizedBox(height: 12),
                                    TextField(
                                      controller: _adminPassCtrl,
                                      obscureText: true,
                                      decoration: const InputDecoration(labelText: 'Password'),
                                    ),
                                    const SizedBox(height: 16),
                                    FilledButton(
                                      onPressed: _loading ? null : _loginAdmin,
                                      child: Text(_loading ? 'Signing in...' : 'Sign In as Admin'),
                                    ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                          if (_error != null) ...[
                            const SizedBox(height: 10),
                            Text(_error!, style: const TextStyle(color: Colors.red, fontWeight: FontWeight.w600)),
                          ],
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 16),
                  const Text(
                    '1-Tap Reviewer Demo Accounts (OTP: 123456)',
                    style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13),
                  ),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      ActionChip(
                        avatar: const Icon(Icons.person, size: 18),
                        label: const Text('Consumer (Active + Streak)'),
                        onPressed: _loading ? null : () => _quickDemoLogin(phone: '9880000001'),
                      ),
                      ActionChip(
                        avatar: const Icon(Icons.person_add, size: 18),
                        label: const Text('Consumer (New / No Sub)'),
                        onPressed: _loading ? null : () => _quickDemoLogin(phone: '9880000020'),
                      ),
                      ActionChip(
                        avatar: const Icon(Icons.delivery_dining, size: 18),
                        label: const Text('Rider (Koramangala Route)'),
                        onPressed: _loading ? null : () => _quickDemoLogin(phone: '9880010001'),
                      ),
                      ActionChip(
                        avatar: const Icon(Icons.admin_panel_settings, size: 18),
                        label: const Text('Admin (Full Access)'),
                        onPressed: _loading ? null : () => _quickDemoLogin(phone: '', isAdmin: true),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
