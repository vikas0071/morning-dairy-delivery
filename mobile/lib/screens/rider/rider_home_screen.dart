import 'dart:io';
import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';
import 'package:image_picker/image_picker.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:uuid/uuid.dart';
import '../../core/formatters.dart';
import '../../state/app_state.dart';

class RiderHomeScreen extends StatefulWidget {
  const RiderHomeScreen({super.key});

  @override
  State<RiderHomeScreen> createState() => _RiderHomeScreenState();
}

class _RiderHomeScreenState extends State<RiderHomeScreen> {
  Map<String, dynamic>? _routeData;
  bool _loading = true;
  bool _showLoadSummary = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _loadRoute();
  }

  Future<void> _loadRoute() async {
    final state = context.read<AppState>();
    setState(() {
      _loading = true;
      _error = null;
    });

    if (state.isOffline && state.cachedRiderRoute != null) {
      setState(() {
        _routeData = state.cachedRiderRoute;
        _loading = false;
      });
      return;
    }

    try {
      final data = await state.api.get('/api/rider/route');
      await state.cacheRiderRoute(data);
      if (mounted) {
        setState(() => _routeData = data);
      }
    } catch (e) {
      if (state.cachedRiderRoute != null) {
        setState(() {
          _routeData = state.cachedRiderRoute;
          _error = 'Offline mode: showing cached route';
        });
      } else {
        setState(() => _error = e.toString());
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<({double lat, double lng})> _getProofLocation(Map<String, dynamic> stop) async {
    try {
      var perm = await Geolocator.checkPermission();
      if (perm == LocationPermission.denied) {
        perm = await Geolocator.requestPermission();
      }
      if (perm == LocationPermission.always || perm == LocationPermission.whileInUse) {
        final pos = await Geolocator.getCurrentPosition(
          locationSettings: const LocationSettings(accuracy: LocationAccuracy.medium, timeLimit: Duration(seconds: 4)),
        );
        return (lat: pos.latitude, lng: pos.longitude);
      }
    } catch (_) {}
    // Fallback to stop coordinates if GPS unavailable in emulator/indoors
    return (
      lat: (stop['customer_lat'] as num?)?.toDouble() ?? 12.9352,
      lng: (stop['customer_lng'] as num?)?.toDouble() ?? 77.6245,
    );
  }

  Future<void> _openMaps(Map<String, dynamic> stop) async {
    final lat = stop['customer_lat'];
    final lng = stop['customer_lng'];
    final query = (lat != null && lng != null)
        ? '$lat,$lng'
        : Uri.encodeComponent((stop['customer_address'] ?? '').toString());
    final uri = Uri.parse('https://www.google.com/maps/search/?api=1&query=$query');
    if (await canLaunchUrl(uri)) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    } else if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not open Maps app')));
    }
  }

  Future<void> _markDeliveredDialog(Map<String, dynamic> stop) async {
    int bottlesCollected = 0;
    final codCtrl = TextEditingController(text: '0');
    File? proofPhoto;
    bool busy = false;

    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModalState) => Padding(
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
              Text('Confirm Delivery: ${stop['customer_name']}',
                  style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
              Text('Order Total: ${formatInr(stop['total_amount_paise'])}',
                  style: const TextStyle(color: Color(0xFF146C43), fontWeight: FontWeight.w700)),
              const SizedBox(height: 12),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Text('Empty Glass Bottles Collected (Due: ${stop['customer_bottles_due'] ?? 0})'),
                  ),
                  const SizedBox(width: 8),
                  Row(
                    children: [
                      IconButton(
                        onPressed: bottlesCollected > 0 ? () => setModalState(() => bottlesCollected--) : null,
                        icon: const Icon(Icons.remove_circle_outline),
                      ),
                      Text('$bottlesCollected', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
                      IconButton(
                        onPressed: () => setModalState(() => bottlesCollected++),
                        icon: const Icon(Icons.add_circle_outline),
                      ),
                    ],
                  ),
                ],
              ),
              TextField(
                controller: codCtrl,
                keyboardType: TextInputType.number,
                decoration: const InputDecoration(
                  labelText: 'Cash Collected (₹, leave 0 for prepaid wallet)',
                ),
              ),
              const SizedBox(height: 10),
              OutlinedButton.icon(
                onPressed: () async {
                  final img = await ImagePicker().pickImage(source: ImageSource.camera, imageQuality: 65);
                  if (img != null) setModalState(() => proofPhoto = File(img.path));
                },
                icon: const Icon(Icons.camera_alt),
                label: Text(proofPhoto == null ? 'Capture Proof Photo (Optional — GPS + Timestamp auto)' : 'Proof Photo Captured ✓'),
              ),
              const SizedBox(height: 14),
              FilledButton.icon(
                style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(50)),
                onPressed: busy
                    ? null
                    : () async {
                        setModalState(() => busy = true);
                        final state = context.read<AppState>();
                        final loc = await _getProofLocation(stop);
                        final idempKey = const Uuid().v4();
                        final capturedIso = DateTime.now().toIso8601String();
                        final codPaise = ((double.tryParse(codCtrl.text) ?? 0) * 100).round();

                        if (state.isOffline) {
                          await state.enqueueOfflineAction(OfflineQueuedAction(
                            idempotencyKey: idempKey,
                            deliveryId: stop['id'],
                            action: 'DELIVERED',
                            localPhotoPath: proofPhoto?.path,
                            proofLat: loc.lat,
                            proofLng: loc.lng,
                            proofCapturedAt: capturedIso,
                            bottlesCollected: bottlesCollected,
                            codCollectedPaise: codPaise,
                            syncAnchor: _routeData?['syncAnchor'],
                            monotonicElapsedMs: state.currentMonotonicElapsedMs,
                          ));
                          if (ctx.mounted) Navigator.pop(ctx);
                          if (mounted) {
                            setState(() => _routeData = state.cachedRiderRoute);
                            ScaffoldMessenger.of(context).showSnackBar(
                              const SnackBar(content: Text('Saved offline! Will sync automatically when online.')),
                            );
                          }
                          return;
                        }

                        try {
                          String? uploadedUrl;
                          if (proofPhoto != null) {
                            uploadedUrl = await state.api.uploadFile(proofPhoto!);
                          }
                          final res = await state.api.post('/api/rider/deliveries/${stop['id']}/mark', {
                            'action': 'DELIVERED',
                            'proofPhotoUrl': uploadedUrl,
                            'proofLat': loc.lat,
                            'proofLng': loc.lng,
                            'proofCapturedAt': capturedIso,
                            'bottlesCollected': bottlesCollected,
                            'codCollectedPaise': codPaise,
                            'idempotencyKey': idempKey,
                          });
                          if (ctx.mounted) Navigator.pop(ctx);
                          if (mounted) {
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(
                                content: Text(
                                  res['insufficientBalance'] == true
                                      ? 'Marked Not Delivered: Insufficient wallet balance'
                                      : 'Marked Delivered! Wallet debited ${formatInr(res['chargedPaise'] ?? 0)}',
                                ),
                              ),
                            );
                            await _loadRoute();
                          }
                        } catch (e) {
                          setModalState(() => busy = false);
                          if (ctx.mounted) {
                            ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text(e.toString())));
                          }
                        }
                      },
                icon: const Icon(Icons.check_circle),
                label: Text(busy ? 'Completing...' : 'Complete Delivery'),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _markNotDeliveredDialog(Map<String, dynamic> stop) async {
    String reason = 'customer_unavailable';
    await showDialog(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDState) => AlertDialog(
          title: Text('Not Delivered: ${stop['customer_name']}'),
          content: RadioGroup<String>(
            groupValue: reason,
            onChanged: (v) {
              if (v != null) setDState(() => reason = v);
            },
            child: const Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                RadioListTile<String>(
                  title: Text('Customer unavailable'),
                  value: 'customer_unavailable',
                ),
                RadioListTile<String>(
                  title: Text('Gate locked'),
                  value: 'gate_locked',
                ),
                RadioListTile<String>(
                  title: Text('Address not found'),
                  value: 'address_not_found',
                ),
              ],
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: Colors.red),
              onPressed: () async {
                final state = context.read<AppState>();
                final loc = await _getProofLocation(stop);
                final idempKey = const Uuid().v4();
                final capturedIso = DateTime.now().toIso8601String();

                if (state.isOffline) {
                  await state.enqueueOfflineAction(OfflineQueuedAction(
                    idempotencyKey: idempKey,
                    deliveryId: stop['id'],
                    action: 'NOT_DELIVERED',
                    notDeliveredReason: reason,
                    proofLat: loc.lat,
                    proofLng: loc.lng,
                    proofCapturedAt: capturedIso,
                    syncAnchor: _routeData?['syncAnchor'],
                    monotonicElapsedMs: state.currentMonotonicElapsedMs,
                  ));
                  if (ctx.mounted) Navigator.pop(ctx);
                  if (mounted) setState(() => _routeData = state.cachedRiderRoute);
                  return;
                }

                await state.api.post('/api/rider/deliveries/${stop['id']}/mark', {
                  'action': 'NOT_DELIVERED',
                  'notDeliveredReason': reason,
                  'proofLat': loc.lat,
                  'proofLng': loc.lng,
                  'proofCapturedAt': capturedIso,
                  'idempotencyKey': idempKey,
                });
                if (ctx.mounted) Navigator.pop(ctx);
                await _loadRoute();
              },
              child: const Text('Confirm Not Delivered'),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _moveStop(int index, int delta) async {
    final stops = List<Map<String, dynamic>>.from(_routeData?['stops'] ?? []);
    final newIndex = index + delta;
    if (newIndex < 0 || newIndex >= stops.length) return;
    final item = stops.removeAt(index);
    stops.insert(newIndex, item);
    setState(() => _routeData!['stops'] = stops);
    try {
      await context.read<AppState>().api.post('/api/rider/route/reorder', {
        'orderedDeliveryIds': stops.map((s) => s['id']).toList(),
      });
    } catch (_) {}
  }

  void _showLeaderboard() {
    final board = List<Map<String, dynamic>>.from(_routeData?['leaderboard'] ?? []);
    showModalBottomSheet(
      context: context,
      builder: (ctx) => Padding(
        padding: const EdgeInsets.all(18),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('Morning Route Leaderboard', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
            const SizedBox(height: 10),
            ...board.map((r) => ListTile(
                  leading: const Text('🏆', style: TextStyle(fontSize: 22)),
                  title: Text(r['name'] ?? ''),
                  trailing: Text('${r['delivered_count']}/${r['total_count']} delivered',
                      style: const TextStyle(fontWeight: FontWeight.w700)),
                )),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final state = context.watch<AppState>();
    final lockout = _routeData?['lockout'] as Map<String, dynamic>? ?? {};
    final isLockedOut = lockout['isLockedOut'] == true;
    final counts = _routeData?['counts'] as Map<String, dynamic>? ?? {};
    final loadSummary = List<Map<String, dynamic>>.from(_routeData?['loadSummary'] ?? []);
    final stops = List<Map<String, dynamic>>.from(_routeData?['stops'] ?? []);

    return Scaffold(
      backgroundColor: const Color(0xFF0F1714),
      appBar: AppBar(
        backgroundColor: const Color(0xFF14221B),
        foregroundColor: Colors.white,
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(state.user?['name'] ?? 'Rider Route', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
            Text('Route ${_routeData?['routeDate'] ?? ''}', style: const TextStyle(fontSize: 11, color: Colors.white70)),
          ],
        ),
        actions: [
          IconButton(tooltip: 'Leaderboard', onPressed: _showLeaderboard, icon: const Icon(Icons.leaderboard)),
          IconButton(tooltip: 'Refresh', onPressed: _loadRoute, icon: const Icon(Icons.refresh)),
          IconButton(tooltip: 'Sign out', onPressed: () => state.logout(), icon: const Icon(Icons.logout)),
        ],
      ),
      body: _loading && _routeData == null
          ? const Center(child: CircularProgressIndicator())
          : ListView(
              padding: const EdgeInsets.all(14),
              children: [
                // Offline Simulation + Pending Sync Bar
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                  decoration: BoxDecoration(
                    color: state.isOffline ? const Color(0xFF78350F) : const Color(0xFF1B2E25),
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(color: Colors.white12),
                  ),
                  child: Column(
                    children: [
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Row(
                            children: [
                              Icon(state.isOffline ? Icons.cloud_off : Icons.cloud_done,
                                  color: state.isOffline ? Colors.amber : Colors.greenAccent, size: 20),
                              const SizedBox(width: 8),
                              Text(
                                state.isOffline ? 'OFFLINE MODE' : 'ONLINE',
                                style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 13),
                              ),
                            ],
                          ),
                          Row(
                            children: [
                              const Text('Simulate Offline', style: TextStyle(color: Colors.white70, fontSize: 12)),
                              Switch(
                                value: state.simulateOffline,
                                onChanged: (v) => state.setSimulateOffline(v),
                              ),
                            ],
                          ),
                        ],
                      ),
                      if (state.offlineQueue.isNotEmpty) ...[
                        const Divider(color: Colors.white24),
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Expanded(
                              child: Text(
                                '${state.offlineQueue.length} offline action(s) queued',
                                style: const TextStyle(color: Colors.amberAccent, fontWeight: FontWeight.w700),
                              ),
                            ),
                            const SizedBox(width: 8),
                            FilledButton.tonal(
                              onPressed: state.isOffline || state.isSyncing
                                  ? null
                                  : () async {
                                      final results = await state.syncOfflineQueue();
                                      await _loadRoute();
                                      if (context.mounted) {
                                        final okCount = results.where((r) => r['ok'] == true).length;
                                        final blockedCount = results.where((r) => r['ok'] != true).length;
                                        ScaffoldMessenger.of(context).showSnackBar(
                                          SnackBar(content: Text('Synced $okCount action(s), $blockedCount rejected')),
                                        );
                                      }
                                    },
                              child: Text(state.isSyncing ? 'Syncing...' : 'Sync Now'),
                            ),
                          ],
                        ),
                      ],
                    ],
                  ),
                ),
                const SizedBox(height: 10),

                // Lockout & Progress Banner
                Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: isLockedOut ? const Color(0xFF7F1D1D) : const Color(0xFF146C43),
                    borderRadius: BorderRadius.circular(14),
                  ),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              isLockedOut
                                  ? 'LOCKED OUT (${lockout['lockoutTime'] ?? '07:00'} IST)'
                                  : 'Lockout at ${lockout['lockoutTime'] ?? '07:00'} IST (${lockout['minutesUntilLockout'] ?? '--'}m left)',
                              style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800),
                            ),
                            Text(
                              'Delivered: ${counts['delivered'] ?? 0} • Pending: ${counts['pending'] ?? 0} • Missed: ${counts['notDelivered'] ?? 0}',
                              style: const TextStyle(color: Colors.white70, fontSize: 12),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 10),

                // Hub Load Summary
                Card(
                  color: const Color(0xFF1B2E25),
                  child: ExpansionTile(
                    initiallyExpanded: _showLoadSummary,
                    onExpansionChanged: (v) => _showLoadSummary = v,
                    iconColor: Colors.white,
                    collapsedIconColor: Colors.white,
                    title: Text('Hub Load Summary (${loadSummary.length} products)',
                        style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700)),
                    children: loadSummary
                        .map((item) => ListTile(
                              dense: true,
                              leading: Text(item['emoji'] ?? '🥛', style: const TextStyle(fontSize: 22)),
                              title: Text('${item['name']} (${item['unit']})',
                                  style: const TextStyle(color: Colors.white)),
                              trailing: Text('${item['totalQuantity']} units',
                                  style: const TextStyle(color: Colors.greenAccent, fontWeight: FontWeight.w800, fontSize: 15)),
                            ))
                        .toList(),
                  ),
                ),
                if (_error != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Text(_error!, style: const TextStyle(color: Colors.amber)),
                  ),
                const SizedBox(height: 10),

                // Ordered Stops
                if (stops.isEmpty)
                  const Card(
                    color: Color(0xFF1B2E25),
                    child: Padding(
                      padding: EdgeInsets.all(24),
                      child: Center(
                        child: Text('No stops assigned for today.', style: TextStyle(color: Colors.white70)),
                      ),
                    ),
                  )
                else
                  ...List.generate(stops.length, (i) {
                    final stop = stops[i];
                    final status = stop['status'] as String;
                    final isPending = status == 'PENDING';
                    final isQueued = stop['queued_offline'] == true;
                    final items = List<Map<String, dynamic>>.from(stop['items'] ?? []);

                    return Card(
                      color: const Color(0xFF1A2822),
                      margin: const EdgeInsets.only(bottom: 12),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(16),
                        side: BorderSide(
                          color: isQueued
                              ? Colors.amber
                              : status == 'DELIVERED'
                                  ? Colors.green
                                  : status == 'NOT_DELIVERED'
                                      ? Colors.redAccent
                                      : Colors.white12,
                        ),
                      ),
                      child: Padding(
                        padding: const EdgeInsets.all(14),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                CircleAvatar(
                                  backgroundColor: const Color(0xFF146C43),
                                  child: Text('${i + 1}',
                                      style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800)),
                                ),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text(stop['customer_name'] ?? '',
                                          style: const TextStyle(
                                              color: Colors.white, fontSize: 16, fontWeight: FontWeight.w800)),
                                      Text(stop['customer_address'] ?? '',
                                          style: const TextStyle(color: Colors.white70, fontSize: 12.5)),
                                    ],
                                  ),
                                ),
                                IconButton(
                                  onPressed: i > 0 ? () => _moveStop(i, -1) : null,
                                  icon: const Icon(Icons.arrow_upward, color: Colors.white60, size: 18),
                                ),
                                IconButton(
                                  onPressed: i < stops.length - 1 ? () => _moveStop(i, 1) : null,
                                  icon: const Icon(Icons.arrow_downward, color: Colors.white60, size: 18),
                                ),
                              ],
                            ),
                            const SizedBox(height: 8),
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                              decoration: BoxDecoration(
                                color: Colors.white.withValues(alpha: 0.08),
                                borderRadius: BorderRadius.circular(8),
                              ),
                              child: Text(
                                '📝 ${stop['delivery_instructions'] ?? 'Leave at door'}  •  🥛 Bottles due: ${stop['customer_bottles_due'] ?? 0}',
                                style: const TextStyle(color: Colors.amberAccent, fontSize: 12.5, fontWeight: FontWeight.w600),
                              ),
                            ),
                            const SizedBox(height: 8),
                            ...items.map((it) => Text(
                                  '${it['emoji'] ?? '🥛'} ${it['quantity']}x ${it['name']} (${it['unit']})',
                                  style: const TextStyle(color: Colors.white, fontSize: 14, fontWeight: FontWeight.w600),
                                )),
                            const SizedBox(height: 12),
                            Row(
                              children: [
                                IconButton.filledTonal(
                                  onPressed: () => _openMaps(stop),
                                  icon: const Icon(Icons.directions),
                                  tooltip: 'Navigate in Maps',
                                ),
                                const SizedBox(width: 8),
                                if (isPending) ...[
                                  Expanded(
                                    child: FilledButton.icon(
                                      style: FilledButton.styleFrom(
                                        backgroundColor: isLockedOut ? Colors.grey : const Color(0xFF16A34A),
                                        minimumSize: const Size.fromHeight(48),
                                      ),
                                      onPressed: isLockedOut ? null : () => _markDeliveredDialog(stop),
                                      icon: const Icon(Icons.check),
                                      label: Text(isLockedOut ? 'Locked Out' : 'Delivered'),
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  Expanded(
                                    child: OutlinedButton.icon(
                                      style: OutlinedButton.styleFrom(
                                        foregroundColor: Colors.redAccent,
                                        side: const BorderSide(color: Colors.redAccent),
                                        minimumSize: const Size.fromHeight(48),
                                      ),
                                      onPressed: () => _markNotDeliveredDialog(stop),
                                      icon: const Icon(Icons.close),
                                      label: const Text('Not Del.'),
                                    ),
                                  ),
                                ] else
                                  Expanded(
                                    child: Container(
                                      padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 12),
                                      decoration: BoxDecoration(
                                        color: isQueued
                                            ? Colors.amber.withValues(alpha: 0.2)
                                            : status == 'DELIVERED'
                                                ? Colors.green.withValues(alpha: 0.2)
                                                : Colors.red.withValues(alpha: 0.2),
                                        borderRadius: BorderRadius.circular(10),
                                      ),
                                      child: Text(
                                        isQueued
                                            ? '⏳ Queued Offline (${friendlyReason(status)})'
                                            : status == 'DELIVERED'
                                                ? '✅ Delivered (${formatInr(stop['total_amount_paise'])})'
                                                : '❌ Not Delivered: ${friendlyReason(stop['not_delivered_reason'])}',
                                        style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700),
                                      ),
                                    ),
                                  ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    );
                  }),
              ],
            ),
    );
  }
}
