import 'package:flutter_test/flutter_test.dart';
import 'package:morning_dairy/core/formatters.dart';
import 'package:morning_dairy/main.dart';
import 'package:morning_dairy/state/app_state.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  test('Formatter formats INR paise and frequencies cleanly', () {
    expect(formatInr(6000), '₹60');
    expect(formatInr(200000), '₹2,000');
    expect(formatFrequency('DAILY', null), 'Daily');
    expect(formatFrequency('WEEKDAYS', [1, 3, 5]), 'Mon, Wed, Fri');
  });

  testWidgets('LoginScreen renders OTP & Demo role buttons', (WidgetTester tester) async {
    SharedPreferences.setMockInitialValues({});
    final state = AppState();
    await state.init();

    await tester.pumpWidget(
      ChangeNotifierProvider.value(
        value: state,
        child: const MorningDairyApp(),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Morning Dairy'), findsOneWidget);
    expect(find.text('Consumer (Active + Streak)'), findsOneWidget);
    expect(find.text('Rider (Koramangala Route)'), findsOneWidget);
    expect(find.text('Admin (Full Access)'), findsOneWidget);
  });
}
