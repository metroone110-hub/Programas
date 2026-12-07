import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:geolocator/geolocator.dart';
import 'package:latlong2/latlong.dart';
import 'package:url_launcher/url_launcher.dart';

import '../models/models.dart';
import '../services/canteen_service.dart';
import '../theme/app_theme.dart';

double haversineDistanceMeters(double lat1, double lng1, double lat2, double lng2) {
  const r = 6371000.0;
  final dLat = (lat2 - lat1) * math.pi / 180.0;
  final dLng = (lng2 - lng1) * math.pi / 180.0;
  final a = math.sin(dLat / 2) * math.sin(dLat / 2) +
      math.cos(lat1 * math.pi / 180.0) *
          math.cos(lat2 * math.pi / 180.0) *
          math.sin(dLng / 2) *
          math.sin(dLng / 2);
  final c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a));
  return r * c;
}

String formatDistance(double meters) {
  if (meters < 1000) {
    return '${meters.round()} m';
  }
  return '${(meters / 1000).toStringAsFixed(1).replaceAll('.', ',')} km';
}

/// Réplique native fidèle du `RadarView.tsx` PWA avec Google Maps SDK,
/// cercle 65 m, WebSocket temps réel `/api/queue/ws` et GPS réel `geolocator`.
class RadarTabView extends StatefulWidget {
  final CanteenService canteenService;

  const RadarTabView({super.key, required this.canteenService});

  @override
  State<RadarTabView> createState() => _RadarTabViewState();
}

class _RadarTabViewState extends State<RadarTabView> {
  int _subTab = 0; // 0 = Ma position, 1 = Restos U, 2 = Trajet
  bool _satelliteMode = true; // Vue hybride/satellite par défaut comme la PWA
  bool _sharingPosition = false;
  bool _startingGps = false;
  String? _gpsError;
  bool _permissionDeniedForever = false;

  Position? _userPos;
  bool _insideCircle = false;
  String? _outsideReason;
  String? _myAnonId;
  int? _serverDistanceMeters;
  String? _lastCanteenId;

  final MapController _mapCtrl = MapController();
  StreamSubscription<Position>? _posSub;
  Timer? _heartbeatTimer;

  @override
  void initState() {
    super.initState();
    final cid = widget.canteenService.selectedCanteen.id;
    _lastCanteenId = cid;
    widget.canteenService.startRadarLive(cid);
  }

  @override
  void dispose() {
    _stopSharing(leaveServer: true, updateState: false);
    widget.canteenService.stopRadarLive();
    _mapCtrl.dispose();
    super.dispose();
  }

  (Color color, String label) _crowdInfo(String level) {
    switch (level) {
      case 'eleve':
        return (const Color(0xFFEF4444), 'Forte affluence');
      case 'moyen':
        return (const Color(0xFFF59E0B), 'Affluence modérée');
      default:
        return (const Color(0xFF10B981), 'Fluide');
    }
  }

  Future<void> _focusCamera(LatLng target, double zoom) async {
    try {
      _mapCtrl.move(target, zoom);
    } catch (_) {}
  }

  Future<void> _startSharing() async {
    if (_startingGps) return;
    setState(() {
      _startingGps = true;
      _gpsError = null;
      _permissionDeniedForever = false;
    });

    try {
      final serviceEnabled = await Geolocator.isLocationServiceEnabled();
      if (!serviceEnabled) {
        if (!mounted) return;
        setState(() {
          _startingGps = false;
          _gpsError = 'Activez la localisation (GPS) sur votre téléphone.';
        });
        return;
      }

      var permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) {
        permission = await Geolocator.requestPermission();
      }
      if (permission == LocationPermission.denied) {
        if (!mounted) return;
        setState(() {
          _startingGps = false;
          _gpsError = 'Autorisation de localisation refusée.';
        });
        return;
      }
      if (permission == LocationPermission.deniedForever) {
        if (!mounted) return;
        setState(() {
          _startingGps = false;
          _permissionDeniedForever = true;
          _gpsError = 'Localisation bloquée dans les paramètres Android.';
        });
        return;
      }

      Position? pos;
      try {
        pos = await Geolocator.getCurrentPosition(
          locationSettings: const LocationSettings(
            accuracy: LocationAccuracy.high,
            timeLimit: Duration(seconds: 10),
          ),
        );
      } catch (_) {
        pos = await Geolocator.getLastKnownPosition();
      }

      if (!mounted) return;
      setState(() {
        _sharingPosition = true;
        _startingGps = false;
        if (pos != null) _userPos = pos;
      });

      if (pos != null) {
        await _sendHeartbeat(pos);
      }

      await _posSub?.cancel();
      _posSub = Geolocator.getPositionStream(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.high,
          distanceFilter: 4,
        ),
      ).listen(
        (nextPos) {
          if (!mounted || !_sharingPosition) return;
          setState(() => _userPos = nextPos);
          unawaited(_sendHeartbeat(nextPos));
        },
        onError: (_) {},
      );

      _heartbeatTimer?.cancel();
      _heartbeatTimer = Timer.periodic(const Duration(seconds: 6), (_) {
        final current = _userPos;
        if (_sharingPosition && current != null) {
          unawaited(_sendHeartbeat(current));
        }
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _startingGps = false;
        _gpsError = 'Impossible de récupérer votre position GPS.';
      });
    }
  }

  Future<void> _sendHeartbeat(Position pos) async {
    final canteen = widget.canteenService.selectedCanteen;
    final res = await widget.canteenService.sendQueueHeartbeat(
      canteenId: canteen.id,
      lat: pos.latitude,
      lng: pos.longitude,
      accuracy: pos.accuracy,
      heading: pos.heading.isFinite ? pos.heading : null,
    );
    if (!mounted) return;
    if (res['ok'] == true) {
      setState(() {
        _insideCircle = res['insideCircle'] == true;
        _outsideReason = res['outsideReason']?.toString();
        _myAnonId = res['anonId']?.toString();
        _serverDistanceMeters = (res['distanceMeters'] as num?)?.toInt();
        _gpsError = null;
      });
    }
  }

  void _stopSharing({bool leaveServer = true, bool updateState = true}) {
    _heartbeatTimer?.cancel();
    _heartbeatTimer = null;
    unawaited(_posSub?.cancel());
    _posSub = null;
    if (leaveServer && _sharingPosition) {
      unawaited(
        widget.canteenService.leaveQueueRadar(
          widget.canteenService.selectedCanteen.id,
        ),
      );
    }
    if (updateState && mounted) {
      setState(() {
        _sharingPosition = false;
        _insideCircle = false;
        _outsideReason = null;
        _myAnonId = null;
        _serverDistanceMeters = null;
      });
    } else {
      _sharingPosition = false;
    }
  }

  Future<void> _openGoogleMapsDirections(Canteen canteen) async {
    final uri = Uri.parse(
      'https://www.google.com/maps/dir/?api=1&destination=${canteen.lat},${canteen.lng}&travelmode=walking',
    );
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final selected = widget.canteenService.selectedCanteen;
    if (_lastCanteenId != selected.id) {
      _lastCanteenId = selected.id;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        unawaited(_focusCamera(LatLng(selected.lat, selected.lng), 17.5));
        if (_sharingPosition && _userPos != null) {
          unawaited(_sendHeartbeat(_userPos!));
        }
      });
    }

    final radar = widget.canteenService.radarSnapshot;
    final canteens = widget.canteenService.canteens;
    final summaries = widget.canteenService.allSummaries;

    final level = radar?.crowdLevel ?? selected.crowdLevel;
    final (crowdColor, crowdLabel) = _crowdInfo(level);
    final activeCount = radar?.activeCount ?? 0;
    final waitLabel = radar == null
        ? '—'
        : activeCount == 0
            ? '0 min'
            : '~${radar.estimatedWaitMinutes} min';
    final paceLabel = radar != null && radar.scansPerMinute > 0
        ? '${radar.scansPerMinute.toStringAsFixed(1)}/min'
        : 'Calme';

    final userPos = _userPos;
    final double? liveDistanceMeters = userPos != null
        ? (_serverDistanceMeters?.toDouble() ??
            haversineDistanceMeters(
              userPos.latitude,
              userPos.longitude,
              selected.lat,
              selected.lng,
            ))
        : null;
    final bool inside65m = _insideCircle || (liveDistanceMeters != null && liveDistanceMeters <= 65.0);

    // Marqueurs FlutterMap (tuiles Satellite Esri / Plan OSM + cercle 65 m)
    final mapMarkers = <Marker>[
      Marker(
        point: LatLng(selected.lat, selected.lng),
        width: 120,
        height: 54,
        alignment: Alignment.topCenter,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
              decoration: BoxDecoration(
                color: AppTheme.primary,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: Colors.white, width: 1.5),
                boxShadow: const [
                  BoxShadow(color: Colors.black26, blurRadius: 6, offset: Offset(0, 2)),
                ],
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.restaurant_rounded, color: Colors.white, size: 12),
                  const SizedBox(width: 4),
                  Flexible(
                    child: Text(
                      selected.name.split(" - ").first,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        color: Colors.white,
                        fontSize: 10.5,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ),
                ],
              ),
            ),
            const Icon(Icons.arrow_drop_down_rounded, color: AppTheme.primary, size: 20),
          ],
        ),
      ),
    ];

    if (radar != null) {
      for (final m in radar.markers) {
        if (_myAnonId != null && m.anonId == _myAnonId) continue;
        mapMarkers.add(
          Marker(
            point: LatLng(m.lat, m.lng),
            width: 18,
            height: 18,
            child: Container(
              decoration: BoxDecoration(
                color: const Color(0xFFF43F5E),
                shape: BoxShape.circle,
                border: Border.all(color: Colors.white, width: 2),
                boxShadow: const [BoxShadow(color: Colors.black26, blurRadius: 4)],
              ),
            ),
          ),
        );
      }
    }

    if (_sharingPosition && userPos != null) {
      mapMarkers.add(
        Marker(
          point: LatLng(userPos.latitude, userPos.longitude),
          width: 26,
          height: 26,
          child: Container(
            decoration: BoxDecoration(
              color: (inside65m ? const Color(0xFF10B981) : const Color(0xFF0EA5E9))
                  .withValues(alpha: 0.25),
              shape: BoxShape.circle,
            ),
            padding: const EdgeInsets.all(5),
            child: Container(
              decoration: BoxDecoration(
                color: inside65m ? const Color(0xFF10B981) : const Color(0xFF0EA5E9),
                shape: BoxShape.circle,
                border: Border.all(color: Colors.white, width: 2.2),
              ),
            ),
          ),
        ),
      );
    }

    final mapCircles = <CircleMarker>[
      CircleMarker(
        point: LatLng(selected.lat, selected.lng),
        radius: 65,
        useRadiusInMeter: true,
        color: crowdColor.withValues(alpha: 0.18),
        borderColor: crowdColor,
        borderStrokeWidth: 2.2,
      ),
    ];

    final mapPolylines = <Polyline>[
      if (_subTab == 2 && _sharingPosition && userPos != null)
        Polyline(
          points: [
            LatLng(userPos.latitude, userPos.longitude),
            LatLng(selected.lat, selected.lng),
          ],
          color: AppTheme.primary,
          strokeWidth: 4.0,
        ),
    ];

    final walkingMins = liveDistanceMeters != null
        ? math.max(1, (liveDistanceMeters / 78.0).round())
        : null;

    return RefreshIndicator(
      color: AppTheme.primary,
      onRefresh: () async {
        await widget.canteenService.fetchQueueRadar(selected.id);
        await widget.canteenService.fetchAllCanteensRadarSummary();
      },
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 110),
        children: [
          // En-tête statut + sélecteur Resto U (identique PWA)
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
                          decoration: BoxDecoration(
                            color: selected.status == 'ouvert'
                                ? const Color(0x1E10B981)
                                : const Color(0x1EEF4444),
                            borderRadius: BorderRadius.circular(20),
                            border: Border.all(
                              color: selected.status == 'ouvert'
                                  ? const Color(0x4D10B981)
                                  : const Color(0x4DEF4444),
                            ),
                          ),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Container(
                                width: 6,
                                height: 6,
                                decoration: BoxDecoration(
                                  color: selected.status == 'ouvert'
                                      ? const Color(0xFF10B981)
                                      : const Color(0xFFEF4444),
                                  shape: BoxShape.circle,
                                ),
                              ),
                              const SizedBox(width: 5),
                              Text(
                                selected.status == 'ouvert' ? 'Ouvert' : 'Fermé',
                                style: TextStyle(
                                  fontSize: 11.5,
                                  fontWeight: FontWeight.w800,
                                  color: selected.status == 'ouvert'
                                      ? const Color(0xFF10B981)
                                      : const Color(0xFFEF4444),
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(width: 6),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
                          decoration: BoxDecoration(
                            color: crowdColor.withValues(alpha: 0.14),
                            borderRadius: BorderRadius.circular(20),
                            border: Border.all(color: crowdColor.withValues(alpha: 0.3)),
                          ),
                          child: Text(
                            crowdLabel,
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.w800,
                              color: crowdColor,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    Text(
                      'Radar 65 m',
                      style: TextStyle(
                        fontSize: 30,
                        fontWeight: FontWeight.w800,
                        letterSpacing: -0.8,
                        height: 1.06,
                        color: c.fg,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      selected.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13.5, color: c.fgSecondary),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Flexible(
                child: Container(
                  height: 40,
                  padding: const EdgeInsets.symmetric(horizontal: 10),
                  decoration: BoxDecoration(
                    color: c.surface,
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(color: c.border),
                  ),
                  child: DropdownButtonHideUnderline(
                    child: DropdownButton<String>(
                      value: selected.id,
                      isExpanded: true,
                      dropdownColor: c.surface,
                      style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700, color: c.fg),
                      items: canteens
                          .map((item) => DropdownMenuItem(
                                value: item.id,
                                child: Text(item.name, overflow: TextOverflow.ellipsis),
                              ))
                          .toList(),
                      onChanged: (id) {
                        final found = canteens.where((e) => e.id == id).firstOrNull;
                        if (found != null) widget.canteenService.selectCanteen(found);
                      },
                    ),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),

          // 3 Cartes KPI : En file | Attente | Passage
          Row(
            children: [
              Expanded(
                child: _KpiCard(
                  icon: Icons.people_outline_rounded,
                  label: 'En file',
                  value: '$activeCount',
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: _KpiCard(
                  icon: Icons.timer_outlined,
                  label: 'Attente',
                  value: waitLabel,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: _KpiCard(
                  icon: Icons.sensors_rounded,
                  label: 'Passage',
                  value: paceLabel,
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),

          // Carte Google Maps Satellite / Plan 65 m (identique PWA)
          Container(
            decoration: BoxDecoration(
              color: c.surface,
              borderRadius: BorderRadius.circular(22),
              border: Border.all(color: c.border),
              boxShadow: [
                BoxShadow(
                  color: Colors.black.withValues(alpha: 0.05),
                  blurRadius: 12,
                  offset: const Offset(0, 4),
                ),
              ],
            ),
            clipBehavior: Clip.antiAlias,
            child: Column(
              children: [
                SizedBox(
                  height: 300,
                  child: Stack(
                    children: [
                      FlutterMap(
                        mapController: _mapCtrl,
                        options: MapOptions(
                          initialCenter: LatLng(selected.lat, selected.lng),
                          initialZoom: 17.5,
                          minZoom: 13.0,
                          maxZoom: 19.5,
                          interactionOptions: const InteractionOptions(
                            flags: InteractiveFlag.all,
                          ),
                        ),
                        children: [
                          if (_satelliteMode) ...[
                            TileLayer(
                              urlTemplate:
                                  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
                              userAgentPackageName: 'ci.crouk.programas',
                              maxNativeZoom: 18,
                              maxZoom: 19.5,
                            ),
                            TileLayer(
                              urlTemplate:
                                  'https://basemaps.cartocdn.com/rastertiles/voyager_only_labels/{z}/{x}/{y}.png',
                              userAgentPackageName: 'ci.crouk.programas',
                              maxNativeZoom: 18,
                              maxZoom: 19.5,
                            ),
                          ] else
                            TileLayer(
                              urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                              userAgentPackageName: 'ci.crouk.programas',
                              maxNativeZoom: 18,
                              maxZoom: 19.5,
                            ),
                          CircleLayer(circles: mapCircles),
                          if (mapPolylines.isNotEmpty) PolylineLayer(polylines: mapPolylines),
                          MarkerLayer(markers: mapMarkers),
                        ],
                      ),
                      Positioned(
                        right: 8,
                        bottom: 6,
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                          decoration: BoxDecoration(
                            color: Colors.black.withValues(alpha: 0.45),
                            borderRadius: BorderRadius.circular(6),
                          ),
                          child: Text(
                            _satelliteMode ? '© Esri Satellite · Carto' : '© OpenStreetMap',
                            style: const TextStyle(color: Colors.white, fontSize: 9.5, fontWeight: FontWeight.w600),
                          ),
                        ),
                      ),
                      // Boutons flottants haut-gauche : Zone 65 m, Moi, Plan/Satellite
                      Positioned(
                        top: 12,
                        left: 12,
                        right: 12,
                        child: Wrap(
                          spacing: 8,
                          runSpacing: 6,
                          children: [
                            _MapPillBtn(
                              icon: Icons.my_location_rounded,
                              label: 'Zone 65 m',
                              onTap: () {
                                HapticFeedback.lightImpact();
                                unawaited(_focusCamera(LatLng(selected.lat, selected.lng), 17.5));
                              },
                            ),
                            if (_sharingPosition && userPos != null)
                              _MapPillBtn(
                                icon: Icons.gps_fixed_rounded,
                                iconColor: const Color(0xFF0EA5E9),
                                label: 'Moi',
                                onTap: () {
                                  HapticFeedback.lightImpact();
                                  unawaited(
                                    _focusCamera(
                                      LatLng(userPos.latitude, userPos.longitude),
                                      16.5,
                                    ),
                                  );
                                },
                              ),
                            _MapPillBtn(
                              icon: Icons.layers_outlined,
                              label: _satelliteMode ? 'Plan' : 'Satellite',
                              onTap: () {
                                HapticFeedback.lightImpact();
                                setState(() => _satelliteMode = !_satelliteMode);
                              },
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
                if (activeCount == 0)
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                    decoration: const BoxDecoration(
                      color: Color(0x1A10B981),
                      border: Border(top: BorderSide(color: Color(0x3310B981))),
                    ),
                    child: Row(
                      children: [
                        Container(
                          width: 8,
                          height: 8,
                          decoration: const BoxDecoration(
                            color: Color(0xFF10B981),
                            shape: BoxShape.circle,
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            'Personne dans le cercle de 65 m pour l’instant.',
                            style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.fg),
                          ),
                        ),
                      ],
                    ),
                  ),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 11),
                  decoration: BoxDecoration(
                    border: Border(top: BorderSide(color: c.border)),
                  ),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Row(
                        children: [
                          Container(
                            width: 10,
                            height: 10,
                            decoration: const BoxDecoration(
                              color: AppTheme.primary,
                              shape: BoxShape.circle,
                            ),
                          ),
                          const SizedBox(width: 6),
                          Text(
                            'En file (65 m)',
                            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.fgSecondary),
                          ),
                          const SizedBox(width: 14),
                          Container(
                            width: 10,
                            height: 10,
                            decoration: const BoxDecoration(
                              color: Color(0xFF0EA5E9),
                              shape: BoxShape.circle,
                            ),
                          ),
                          const SizedBox(width: 6),
                          Text(
                            'Vous',
                            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.fgSecondary),
                          ),
                        ],
                      ),
                      Text(
                        'Rayon : 65 m',
                        style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.fgSecondary),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),

          // 3 Sous-onglets : Ma position | Restos U | Trajet
          Container(
            padding: const EdgeInsets.all(5),
            decoration: BoxDecoration(
              color: c.surface,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: c.border),
            ),
            child: Row(
              children: [
                _SubTabBtn(
                  icon: Icons.sensors_rounded,
                  label: 'Ma position',
                  active: _subTab == 0,
                  onTap: () => setState(() => _subTab = 0),
                ),
                _SubTabBtn(
                  icon: Icons.people_outline_rounded,
                  label: 'Restos U',
                  active: _subTab == 1,
                  onTap: () {
                    setState(() => _subTab = 1);
                    unawaited(widget.canteenService.fetchAllCanteensRadarSummary());
                  },
                ),
                _SubTabBtn(
                  icon: Icons.directions_walk_rounded,
                  label: 'Trajet',
                  active: _subTab == 2,
                  onTap: () => setState(() => _subTab = 2),
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),

          if (_subTab == 0)
            Container(
              padding: const EdgeInsets.all(18),
              decoration: BoxDecoration(
                color: c.surface,
                borderRadius: BorderRadius.circular(20),
                border: Border.all(color: c.border),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Row(
                        children: [
                          const Icon(Icons.location_on_outlined, color: AppTheme.primary, size: 20),
                          const SizedBox(width: 8),
                          Text(
                            'Ma position',
                            style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: c.fg),
                          ),
                        ],
                      ),
                      if (_sharingPosition)
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                          decoration: BoxDecoration(
                            color: const Color(0x1E10B981),
                            borderRadius: BorderRadius.circular(20),
                          ),
                          child: const Text(
                            'Activée',
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.w800,
                              color: Color(0xFF10B981),
                            ),
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  if (_gpsError != null) ...[
                    Container(
                      padding: const EdgeInsets.all(12),
                      margin: const EdgeInsets.only(bottom: 12),
                      decoration: BoxDecoration(
                        color: AppTheme.danger.withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(14),
                        border: Border.all(color: AppTheme.danger.withValues(alpha: 0.3)),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            _gpsError!,
                            style: const TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w700,
                              color: AppTheme.danger,
                            ),
                          ),
                          if (_permissionDeniedForever) ...[
                            const SizedBox(height: 8),
                            TextButton(
                              onPressed: Geolocator.openAppSettings,
                              child: const Text('Ouvrir les paramètres Android'),
                            ),
                          ],
                        ],
                      ),
                    ),
                  ],
                  if (_sharingPosition && userPos != null) ...[
                    Container(
                      padding: const EdgeInsets.all(14),
                      margin: const EdgeInsets.only(bottom: 14),
                      decoration: BoxDecoration(
                        color: inside65m ? const Color(0x1810B981) : const Color(0x180EA5E9),
                        borderRadius: BorderRadius.circular(16),
                        border: Border.all(
                          color: inside65m ? const Color(0x4010B981) : const Color(0x400EA5E9),
                        ),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Icon(
                                inside65m ? Icons.check_circle_rounded : Icons.explore_outlined,
                                size: 18,
                                color: inside65m ? const Color(0xFF10B981) : const Color(0xFF0EA5E9),
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  inside65m
                                      ? 'Vous êtes dans le cercle de 65 m'
                                      : liveDistanceMeters != null
                                          ? 'À ${formatDistance(liveDistanceMeters)} du Resto U'
                                          : 'Calcul de la distance...',
                                  style: TextStyle(
                                    fontSize: 14,
                                    fontWeight: FontWeight.w800,
                                    color: inside65m ? const Color(0xFF10B981) : const Color(0xFF0EA5E9),
                                  ),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 6),
                          Text(
                            inside65m
                                ? 'Votre présence anonyme est visible sur le radar.'
                                : _outsideReason == 'low_accuracy'
                                    ? 'Signal GPS approximatif (±${userPos.accuracy.round()} m) : placez-vous dans un endroit dégagé.'
                                    : 'Hors du périmètre de 65 m : votre position reste privée.',
                            style: TextStyle(fontSize: 12.5, color: c.fgSecondary, height: 1.35),
                          ),
                        ],
                      ),
                    ),
                    SizedBox(
                      height: 48,
                      child: ElevatedButton.icon(
                        onPressed: () {
                          HapticFeedback.mediumImpact();
                          _stopSharing(leaveServer: true, updateState: true);
                        },
                        icon: const Icon(Icons.stop_circle_outlined, size: 18),
                        label: const Text('Arrêter le partage'),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: const Color(0xFFEF4444),
                          foregroundColor: Colors.white,
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                        ),
                      ),
                    ),
                  ] else ...[
                    Text(
                      'Activez le partage anonyme pour apparaître dans le rayon de 65 m lorsque vous attendez au Resto U.',
                      style: TextStyle(fontSize: 13, color: c.fgSecondary, height: 1.4),
                    ),
                    const SizedBox(height: 14),
                    SizedBox(
                      height: 48,
                      child: ElevatedButton.icon(
                        onPressed: _startingGps
                            ? null
                            : () {
                                HapticFeedback.mediumImpact();
                                unawaited(_startSharing());
                              },
                        icon: _startingGps
                            ? const SizedBox(
                                width: 18,
                                height: 18,
                                child: CircularProgressIndicator(strokeWidth: 2.2, color: Colors.white),
                              )
                            : const Icon(Icons.sensors_rounded, size: 18),
                        label: Text(_startingGps ? 'Localisation GPS...' : 'Partager ma position'),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: AppTheme.primary,
                          foregroundColor: Colors.white,
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                        ),
                      ),
                    ),
                  ],
                ],
              ),
            )
          else if (_subTab == 1)
            Container(
              padding: const EdgeInsets.all(18),
              decoration: BoxDecoration(
                color: c.surface,
                borderRadius: BorderRadius.circular(20),
                border: Border.all(color: c.border),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    'Restaurants UPGC',
                    style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: c.fg),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    'Choisissez le restaurant le plus fluide.',
                    style: TextStyle(fontSize: 12.5, color: c.fgSecondary),
                  ),
                  const SizedBox(height: 12),
                  for (final canteen in canteens) ...[
                    Builder(
                      builder: (_) {
                        final s = summaries.where((e) => e.canteenId == canteen.id).firstOrNull;
                        final count = s?.activeCount ?? (canteen.id == selected.id ? activeCount : 0);
                        final wait = s?.estimatedWaitMinutes ?? 0;
                        final (cColor, _) = _crowdInfo(s?.crowdLevel ?? 'faible');
                        final isSel = canteen.id == selected.id;
                        return Container(
                          margin: const EdgeInsets.only(bottom: 8),
                          child: InkWell(
                            borderRadius: BorderRadius.circular(16),
                            onTap: () {
                              HapticFeedback.selectionClick();
                              widget.canteenService.selectCanteen(canteen);
                            },
                            child: Container(
                              padding: const EdgeInsets.all(14),
                              decoration: BoxDecoration(
                                color: isSel ? AppTheme.primary.withValues(alpha: 0.08) : c.bg,
                                borderRadius: BorderRadius.circular(16),
                                border: Border.all(
                                  color: isSel ? AppTheme.primary.withValues(alpha: 0.45) : c.border,
                                ),
                              ),
                              child: Row(
                                children: [
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                          canteen.name,
                                          style: TextStyle(
                                            fontSize: 13.5,
                                            fontWeight: FontWeight.w800,
                                            color: c.fg,
                                          ),
                                        ),
                                        const SizedBox(height: 2),
                                        Text(
                                          canteen.campus,
                                          style: TextStyle(fontSize: 12, color: c.fgSecondary),
                                        ),
                                      ],
                                    ),
                                  ),
                                  Column(
                                    crossAxisAlignment: CrossAxisAlignment.end,
                                    children: [
                                      Text(
                                        '$count pers.',
                                        style: TextStyle(
                                          fontSize: 14,
                                          fontWeight: FontWeight.w900,
                                          color: c.fg,
                                        ),
                                      ),
                                      const SizedBox(height: 3),
                                      Container(
                                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                                        decoration: BoxDecoration(
                                          color: cColor.withValues(alpha: 0.14),
                                          borderRadius: BorderRadius.circular(12),
                                        ),
                                        child: Text(
                                          wait > 0 ? '~$wait min' : 'Fluide',
                                          style: TextStyle(
                                            fontSize: 11,
                                            fontWeight: FontWeight.w700,
                                            color: cColor,
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ],
                              ),
                            ),
                          ),
                        );
                      },
                    ),
                  ],
                ],
              ),
            )
          else
            Container(
              padding: const EdgeInsets.all(18),
              decoration: BoxDecoration(
                color: c.surface,
                borderRadius: BorderRadius.circular(20),
                border: Border.all(color: c.border),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      const Icon(Icons.navigation_rounded, color: AppTheme.primary, size: 19),
                      const SizedBox(width: 8),
                      Text(
                        'Trajet à pied',
                        style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: c.fg),
                      ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Distance et temps de marche jusqu’au Resto U.',
                    style: TextStyle(fontSize: 12.5, color: c.fgSecondary),
                  ),
                  const SizedBox(height: 14),
                  if (_sharingPosition && liveDistanceMeters != null)
                    Container(
                      padding: const EdgeInsets.all(14),
                      margin: const EdgeInsets.only(bottom: 14),
                      decoration: BoxDecoration(
                        color: c.bg,
                        borderRadius: BorderRadius.circular(16),
                        border: Border.all(color: c.border),
                      ),
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.spaceAround,
                        children: [
                          Column(
                            children: [
                              Text(
                                formatDistance(liveDistanceMeters),
                                style: TextStyle(
                                  fontSize: 18,
                                  fontWeight: FontWeight.w900,
                                  color: c.fg,
                                ),
                              ),
                              Text(
                                'Distance',
                                style: TextStyle(fontSize: 11.5, color: c.fgSecondary),
                              ),
                            ],
                          ),
                          Container(width: 1, height: 30, color: c.border),
                          Column(
                            children: [
                              Text(
                                '~$walkingMins min',
                                style: const TextStyle(
                                  fontSize: 18,
                                  fontWeight: FontWeight.w900,
                                  color: AppTheme.primary,
                                ),
                              ),
                              Text(
                                'À pied',
                                style: TextStyle(fontSize: 11.5, color: c.fgSecondary),
                              ),
                            ],
                          ),
                        ],
                      ),
                    )
                  else
                    Padding(
                      padding: const EdgeInsets.only(bottom: 14),
                      child: SizedBox(
                        height: 46,
                        child: OutlinedButton.icon(
                          onPressed: _startingGps ? null : () => unawaited(_startSharing()),
                          icon: const Icon(Icons.gps_fixed_rounded, size: 18),
                          label: const Text('Activer ma position GPS'),
                        ),
                      ),
                    ),
                  SizedBox(
                    height: 48,
                    child: ElevatedButton.icon(
                      onPressed: () => _openGoogleMapsDirections(selected),
                      icon: const Icon(Icons.directions_rounded, size: 18),
                      label: const Text('Ouvrir dans Google Maps'),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: AppTheme.primary,
                        foregroundColor: Colors.white,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                      ),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

class _KpiCard extends StatelessWidget {
  final IconData icon;
  final String label;
  final String value;

  const _KpiCard({
    required this.icon,
    required this.label,
    required this.value,
  });

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 14),
      decoration: BoxDecoration(
        color: c.surface,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: c.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(icon, size: 14, color: AppTheme.primary),
              const SizedBox(width: 5),
              Expanded(
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w600,
                    color: c.fgSecondary,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            value,
            style: TextStyle(
              fontSize: 20,
              fontWeight: FontWeight.w800,
              color: c.fg,
            ),
          ),
        ],
      ),
    );
  }
}

class _MapPillBtn extends StatelessWidget {
  final IconData icon;
  final Color? iconColor;
  final String label;
  final VoidCallback onTap;

  const _MapPillBtn({
    required this.icon,
    this.iconColor,
    required this.label,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return Material(
      color: c.surface.withValues(alpha: 0.94),
      borderRadius: BorderRadius.circular(20),
      elevation: 3,
      child: InkWell(
        borderRadius: BorderRadius.circular(20),
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(20),
            border: Border.all(color: c.border),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: 15, color: iconColor ?? AppTheme.primary),
              const SizedBox(width: 6),
              Text(
                label,
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w800,
                  color: c.fg,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SubTabBtn extends StatelessWidget {
  final IconData icon;
  final String label;
  final bool active;
  final VoidCallback onTap;

  const _SubTabBtn({
    required this.icon,
    required this.label,
    required this.active,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return Expanded(
      child: InkWell(
        borderRadius: BorderRadius.circular(13),
        onTap: onTap,
        child: Container(
          height: 42,
          decoration: BoxDecoration(
            color: active ? AppTheme.primary : Colors.transparent,
            borderRadius: BorderRadius.circular(13),
          ),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(
                icon,
                size: 16,
                color: active ? Colors.white : c.fgSecondary,
              ),
              const SizedBox(width: 5),
              Flexible(
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w800,
                    color: active ? Colors.white : c.fgSecondary,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
