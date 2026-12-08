import 'package:intl/intl.dart';

String formatInr(num paise, {bool decimals = false}) {
  final rupees = paise / 100.0;
  final fmt = NumberFormat.currency(
    locale: 'en_IN',
    symbol: '₹',
    decimalDigits: decimals ? 2 : (rupees % 1 == 0 ? 0 : 2),
  );
  return fmt.format(rupees);
}

String friendlyReason(String? code) {
  if (code == null || code.isEmpty) return '';
  return code
      .replaceAll('_', ' ')
      .split(' ')
      .map((w) => w.isEmpty ? w : '${w[0].toUpperCase()}${w.substring(1)}')
      .join(' ');
}

String formatFrequency(String freq, List<dynamic>? weekdays) {
  switch (freq) {
    case 'DAILY':
      return 'Daily';
    case 'ALTERNATE_DAYS':
      return 'Alternate Days';
    case 'WEEKDAYS':
      const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      if (weekdays == null || weekdays.isEmpty) return 'Selected Days';
      return weekdays.map((d) => names[(d as int) % 7]).join(', ');
    default:
      return freq;
  }
}
