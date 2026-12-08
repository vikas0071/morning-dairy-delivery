import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'screens/admin/admin_shell.dart';
import 'screens/consumer/consumer_shell.dart';
import 'screens/login_screen.dart';
import 'screens/rider/rider_home_screen.dart';
import 'state/app_state.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final appState = AppState();
  await appState.init();
  runApp(
    ChangeNotifierProvider.value(
      value: appState,
      child: const MorningDairyApp(),
    ),
  );
}

class MorningDairyApp extends StatelessWidget {
  const MorningDairyApp({super.key});

  @override
  Widget build(BuildContext context) {
    final seed = const Color(0xFF146C43);
    return MaterialApp(
      title: 'Morning Dairy',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        colorScheme: ColorScheme.fromSeed(
          seedColor: seed,
          surface: const Color(0xFFF7FAF8),
        ),
        scaffoldBackgroundColor: const Color(0xFFF4F7F5),
        cardTheme: CardThemeData(
          color: Colors.white,
          elevation: 0,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(16),
            side: const BorderSide(color: Color(0xFFE0E8E3)),
          ),
        ),
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          fillColor: Colors.white,
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
            borderSide: const BorderSide(color: Color(0xFFD5E0DA)),
          ),
          enabledBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
            borderSide: const BorderSide(color: Color(0xFFD5E0DA)),
          ),
          contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        ),
      ),
      home: Consumer<AppState>(
        builder: (context, state, _) {
          if (!state.initialized) {
            return const Scaffold(body: Center(child: CircularProgressIndicator()));
          }
          if (!state.isLoggedIn) {
            return const LoginScreen();
          }
          switch (state.role) {
            case 'RIDER':
              return const RiderHomeScreen();
            case 'ADMIN':
              return const AdminShell();
            default:
              return const ConsumerShell();
          }
        },
      ),
    );
  }
}
