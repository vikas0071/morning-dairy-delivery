import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../core/api_client.dart';
import '../core/config.dart';

class OfflineQueuedAction {
  final String idempotencyKey;
  final String deliveryId;
  final String action;
  final String? notDeliveredReason;
  final String? localPhotoPath;
  final double? proofLat;
  final double? proofLng;
  final String proofCapturedAt;
  final int bottlesCollected;
  final int codCollectedPaise;
  final Map<String, dynamic>? syncAnchor;
  final int monotonicElapsedMs;

  OfflineQueuedAction({
    required this.idempotencyKey,
    required this.deliveryId,
    required this.action,
    this.notDeliveredReason,
    this.localPhotoPath,
    this.proofLat,
    this.proofLng,
    required this.proofCapturedAt,
    this.bottlesCollected = 0,
    this.codCollectedPaise = 0,
    this.syncAnchor,
    required this.monotonicElapsedMs,
  });

  Map<String, dynamic> toJson() => {
        'idempotencyKey': idempotencyKey,
        'deliveryId': deliveryId,
        'action': action,
        'notDeliveredReason': notDeliveredReason,
        'localPhotoPath': localPhotoPath,
        'proofLat': proofLat,
        'proofLng': proofLng,
        'proofCapturedAt': proofCapturedAt,
        'bottlesCollected': bottlesCollected,
        'codCollectedPaise': codCollectedPaise,
        'syncAnchor': syncAnchor,
        'monotonicElapsedMs': monotonicElapsedMs,
      };

  factory OfflineQueuedAction.fromJson(Map<String, dynamic> json) => OfflineQueuedAction(
        idempotencyKey: json['idempotencyKey'],
        deliveryId: json['deliveryId'],
        action: json['action'],
        notDeliveredReason: json['notDeliveredReason'],
        localPhotoPath: json['localPhotoPath'],
        proofLat: (json['proofLat'] as num?)?.toDouble(),
        proofLng: (json['proofLng'] as num?)?.toDouble(),
        proofCapturedAt: json['proofCapturedAt'],
        bottlesCollected: json['bottlesCollected'] ?? 0,
        codCollectedPaise: json['codCollectedPaise'] ?? 0,
        syncAnchor: json['syncAnchor'] as Map<String, dynamic>?,
        monotonicElapsedMs: json['monotonicElapsedMs'] ?? 0,
      );
}

class AppState extends ChangeNotifier {
  static const _kTokenKey = 'dairy_token';
  static const _kUserKey = 'dairy_user';
  static const _kBaseUrlKey = 'dairy_base_url';
  static const _kOfflineQueueKey = 'dairy_rider_offline_queue';
  static const _kCachedRouteKey = 'dairy_rider_cached_route';
  static const _kAnchorReceivedMsKey = 'dairy_rider_anchor_ms';

  late ApiClient api;
  Map<String, dynamic>? user;
  bool initialized = false;

  // Rider offline state
  bool simulateOffline = false;
  bool deviceHasNetwork = true;
  List<OfflineQueuedAction> offlineQueue = [];
  Map<String, dynamic>? cachedRiderRoute;
  final Stopwatch _anchorStopwatch = Stopwatch();
  StreamSubscription? _connSub;
  bool isSyncing = false;

  bool get isLoggedIn => api.token != null && api.token!.isNotEmpty && user != null;
  String get role => (user?['role'] ?? '').toString();
  bool get isOffline => simulateOffline || !deviceHasNetwork;

  AppState() {
    api = ApiClient(baseUrl: AppConfig.defaultBaseUrl);
  }

  Future<void> init() async {
    final prefs = await SharedPreferences.getInstance();
    final savedUrl = prefs.getString(_kBaseUrlKey);
    if (savedUrl != null && savedUrl.isNotEmpty) {
      api.baseUrl = savedUrl;
    }
    api.token = prefs.getString(_kTokenKey);
    final userRaw = prefs.getString(_kUserKey);
    if (userRaw != null && userRaw.isNotEmpty) {
      user = jsonDecode(userRaw) as Map<String, dynamic>;
    }

    final qRaw = prefs.getString(_kOfflineQueueKey);
    if (qRaw != null && qRaw.isNotEmpty) {
      final list = jsonDecode(qRaw) as List<dynamic>;
      offlineQueue = list.map((e) => OfflineQueuedAction.fromJson(e as Map<String, dynamic>)).toList();
    }

    final routeRaw = prefs.getString(_kCachedRouteKey);
    if (routeRaw != null && routeRaw.isNotEmpty) {
      cachedRiderRoute = jsonDecode(routeRaw) as Map<String, dynamic>;
    }

    _connSub = Connectivity().onConnectivityChanged.listen((results) {
      final hasNet = results.any((r) => r != ConnectivityResult.none);
      final wasOffline = !deviceHasNetwork;
      deviceHasNetwork = hasNet;
      if (wasOffline && hasNet && !simulateOffline && offlineQueue.isNotEmpty && role == 'RIDER') {
        syncOfflineQueue();
      }
      notifyListeners();
    });

    // Validate token quietly if logged in
    if (isLoggedIn) {
      try {
        final me = await api.get('/api/me');
        user = me['user'];
        await prefs.setString(_kUserKey, jsonEncode(user));
      } on ApiException catch (e) {
        if (e.statusCode == 401) {
          await logout();
        }
      } catch (_) {
        // Offline at startup — keep cached session!
      }
    }

    initialized = true;
    notifyListeners();
  }

  Future<void> setBaseUrl(String url) async {
    api.baseUrl = url.trim();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kBaseUrlKey, api.baseUrl);
    notifyListeners();
  }

  Future<void> loginWithOtp({
    required String phone,
    required String otp,
    String? name,
    String? address,
    String? referralCode,
  }) async {
    final res = await api.post('/api/auth/verify-otp', {
      'phone': phone.trim(),
      'otp': otp.trim(),
      if (name != null && name.isNotEmpty) 'name': name.trim(),
      if (address != null && address.isNotEmpty) 'address': address.trim(),
      if (referralCode != null && referralCode.isNotEmpty) 'referralCode': referralCode.trim(),
    });
    await _saveSession(res['token'], res['user']);
  }

  Future<void> loginAdmin({required String identifier, required String password}) async {
    final res = await api.post('/api/auth/admin-login', {
      'email': identifier.trim(),
      'password': password.trim(),
    });
    await _saveSession(res['token'], res['user']);
  }

  Future<void> _saveSession(String token, Map<String, dynamic> userData) async {
    api.token = token;
    user = userData;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kTokenKey, token);
    await prefs.setString(_kUserKey, jsonEncode(userData));
    notifyListeners();
  }

  Future<void> refreshUser() async {
    final me = await api.get('/api/me');
    user = me['user'];
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kUserKey, jsonEncode(user));
    notifyListeners();
  }

  Future<void> logout() async {
    api.token = null;
    user = null;
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_kTokenKey);
    await prefs.remove(_kUserKey);
    notifyListeners();
  }

  // ==================== RIDER OFFLINE SUPPORT ====================
  Future<void> cacheRiderRoute(Map<String, dynamic> route) async {
    cachedRiderRoute = route;
    _anchorStopwatch
      ..reset()
      ..start();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kCachedRouteKey, jsonEncode(route));
    await prefs.setInt(_kAnchorReceivedMsKey, DateTime.now().millisecondsSinceEpoch);
    notifyListeners();
  }

  int get currentMonotonicElapsedMs => _anchorStopwatch.elapsedMilliseconds;

  void setSimulateOffline(bool val) {
    simulateOffline = val;
    notifyListeners();
    if (!val && deviceHasNetwork && offlineQueue.isNotEmpty) {
      syncOfflineQueue();
    }
  }

  Future<void> enqueueOfflineAction(OfflineQueuedAction action) async {
    // Prevent queuing duplicate actions for the same deliveryId
    offlineQueue.removeWhere((a) => a.deliveryId == action.deliveryId);
    offlineQueue.add(action);
    await _persistQueue();

    // Optimistically update cached route stop status so rider sees instant feedback
    if (cachedRiderRoute != null && cachedRiderRoute!['stops'] is List) {
      final stops = List<Map<String, dynamic>>.from(cachedRiderRoute!['stops']);
      for (final s in stops) {
        if (s['id'] == action.deliveryId) {
          s['status'] = action.action;
          s['not_delivered_reason'] = action.notDeliveredReason;
          s['queued_offline'] = true;
        }
      }
      cachedRiderRoute!['stops'] = stops;
    }
    notifyListeners();
  }

  Future<void> _persistQueue() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kOfflineQueueKey, jsonEncode(offlineQueue.map((e) => e.toJson()).toList()));
  }

  Future<List<Map<String, dynamic>>> syncOfflineQueue() async {
    if (offlineQueue.isEmpty || isOffline || isSyncing) return [];
    isSyncing = true;
    notifyListeners();

    final syncResults = <Map<String, dynamic>>[];
    try {
      final payloadActions = <Map<String, dynamic>>[];
      for (final item in offlineQueue) {
        String? uploadedPhotoUrl;
        if (item.localPhotoPath != null && item.localPhotoPath!.isNotEmpty) {
          final file = File(item.localPhotoPath!);
          if (await file.exists()) {
            try {
              uploadedPhotoUrl = await api.uploadFile(file);
            } catch (_) {}
          }
        }
        payloadActions.add({
          'idempotencyKey': item.idempotencyKey,
          'deliveryId': item.deliveryId,
          'action': item.action,
          'notDeliveredReason': item.notDeliveredReason,
          'proofPhotoUrl': uploadedPhotoUrl,
          'proofLat': item.proofLat,
          'proofLng': item.proofLng,
          'proofCapturedAt': item.proofCapturedAt,
          'bottlesCollected': item.bottlesCollected,
          'codCollectedPaise': item.codCollectedPaise,
          'offlineSync': {
            'isOfflineAction': true,
            'syncAnchor': item.syncAnchor,
            'monotonicElapsedMs': item.monotonicElapsedMs,
            'clientActionAt': item.proofCapturedAt,
          },
        });
      }

      final res = await api.post('/api/rider/sync-batch', {'actions': payloadActions});
      final results = List<Map<String, dynamic>>.from(res['results'] ?? []);
      syncResults.addAll(results);

      // Remove synced (or permanently lockout-rejected) actions from queue
      final completedKeys = results
          .where((r) => r['ok'] == true || r['code'] == 'LOCKOUT_ACTIVE')
          .map((r) => r['idempotencyKey'])
          .toSet();
      offlineQueue.removeWhere((a) => completedKeys.contains(a.idempotencyKey));
      await _persistQueue();
    } finally {
      isSyncing = false;
      notifyListeners();
    }
    return syncResults;
  }

  @override
  void dispose() {
    _connSub?.cancel();
    super.dispose();
  }
}
