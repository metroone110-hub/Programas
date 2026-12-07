import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;
import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:geolocator/geolocator.dart';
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

/// Vue Radar 65 m haute définition avec tuiles Google Satellite & Plan,
/// cercle de 65 m interactif, WebSocket temps réel et suivi GPS précis.
class RadarTabView extends StatefulWidget {
  final CanteenService canteenService;
  const RadarTabView({super.key, required this.canteenService});

  @override
  State<RadarTabView> createState() => _RadarTabViewState();
}

class _RadarTabViewState extends State<RadarTabView> {
  int _subTab = 0; // 0 = Ma position, 1 = Restos U, 2 = Trajet
  bool _satelliteMode = true;
  bool _sharingPosition = false;
  bool _startingGps = false;
  String? _gpsError;
  Position? _userPos;
  bool _insideCircle = false;
  String? _outsideReason;
  String? _myAnonId;
  int? _serverDistanceMeters;
  String? _lastCanteenId;
  
  late final WebViewController _webController;
  bool _webControllerReady = false;
  StreamSubscription<Position>? _posSub;
  Timer? _heartbeatTimer;

  @override
  void initState() {
    super.initState();
    final selected = widget.canteenService.selectedCanteen;
    _lastCanteenId = selected.id;
    widget.canteenService.startRadarLive(selected.id);
    _initWebController(selected);
  }

  void _initWebController(Canteen selected) {
    final html = _buildMapHtml(selected);
    _webController = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(const Color(0xFF0C0C0E))
      ..setNavigationDelegate(
        NavigationDelegate(
          onPageFinished: (_) {
            _webControllerReady = true;
            if (_userPos != null) {
              _syncPositionToWebMap(_userPos!.latitude, _userPos!.longitude, _insideCircle);
            }
          },
        ),
      )
      ..loadHtmlString(html);
  }

  String _buildMapHtml(Canteen selected) {
    final lat = selected.lat;
    final lng = selected.lng;
    // Google Satellite (lyrs=y : hybrid satellite + labels, lyrs=m : standard roadmap)
    final googleTileUrl = _satelliteMode
        ? 'https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}'
        : 'https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}';
    final fallbackTileUrl = _satelliteMode
        ? 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
        : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

    return '''<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <style>
    * { -webkit-tap-highlight-color: transparent; }
    body, html { margin: 0; padding: 0; height: 100%; width: 100%; background: #0c0c0e; overflow: hidden; }
    #map { height: 100%; width: 100%; }
    .leaflet-control-attribution { display: none !important; }
    .custom-canteen-pin {
      background: #ea580c;
      width: 24px;
      height: 24px;
      border-radius: 50%;
      border: 3px solid #ffffff;
      box-shadow: 0 4px 14px rgba(0,0,0,0.6);
      display: flex;
      align-items: center;
      justify-content: center;
      color: white;
      font-weight: 900;
      font-size: 11px;
      font-family: sans-serif;
    }
    .custom-student-pin {
      background: #ec4899;
      width: 12px;
      height: 12px;
      border-radius: 50%;
      border: 2px solid #ffffff;
      box-shadow: 0 2px 6px rgba(0,0,0,0.5);
    }
  </style>
</head>
<body>
  <div id="map"></div>
  <script>
    var map = L.map('map', {
      zoomControl: false,
      attributionControl: false,
      maxZoom: 19
    }).setView([''' + str(lat) + ''', ''' + str(lng) + '''], 18);

    var mainLayer = L.tileLayer('''' + googleTileUrl + '''', {
      maxZoom: 19,
      subdomains: ['mt0', 'mt1', 'mt2', 'mt3']
    }).addTo(map);

    mainLayer.on('tileerror', function() {
      L.tileLayer('''' + fallbackTileUrl + '''', { maxZoom: 19 }).addTo(map);
    });

    var canteenIcon = L.divIcon({
      className: '',
      html: '<div class="custom-canteen-pin">U</div>',
      iconSize: [24, 24],
      iconAnchor: [12, 12]
    });

    var canteenMarker = L.marker([''' + str(lat) + ''', ''' + str(lng) + '''], { icon: canteenIcon }).addTo(map);
    canteenMarker.bindPopup("<b>''' + selected.name + '''</b><br/>Resto U 1 - CROU-K").openPopup();

    var circle65m = L.circle([''' + str(lat) + ''', ''' + str(lng) + '''], {
      color: '#10b981',
      fillColor: '#10b981',
      fillOpacity: 0.18,
      weight: 2.5,
      radius: 65
    }).addTo(map);

    var studentMarkers = {};
    window.updateStudents = function(list) {
      for (var id in studentMarkers) {
        map.removeLayer(studentMarkers[id]);
      }
      studentMarkers = {};
      list.forEach(function(s) {
        var icon = L.divIcon({
          className: '',
          html: '<div class="custom-student-pin"></div>',
          iconSize: [12, 12],
          iconAnchor: [6, 6]
        });
        studentMarkers[s.anonId] = L.marker([s.lat, s.lng], { icon: icon }).addTo(map);
      });
    };

    var userMarker = null;
    window.updateUserPos = function(uLat, uLng, isInside) {
      var color = isInside ? '#10b981' : '#0ea5e9';
      var userIcon = L.divIcon({
        className: '',
        html: '<div style="background:' + color + ';width:16px;height:16px;border-radius:50%;border:3px solid #fff;box-shadow:0 0 10px rgba(0,0,0,0.6);"></div>',
        iconSize: [16, 16],
        iconAnchor: [8, 8]
      });

      if (!userMarker) {
        userMarker = L.marker([uLat, uLng], { icon: userIcon }).addTo(map).bindPopup("<b>Votre position GPS</b>");
      } else {
        userMarker.setLatLng([uLat, uLng]);
        userMarker.setIcon(userIcon);
      }
    };

    window.centerOn = function(cLat, cLng, zoom) {
      map.flyTo([cLat, cLng], zoom, { duration: 0.8 });
    };
  </script>
</body>
</html>''';
  }

  void _syncPositionToWebMap(double lat, double lng, bool isInside) {
    if (!_webControllerReady) return;
    try {
      _webController.runJavaScript('window.updateUserPos($lat, $lng, $isInside);');
    } catch (_) {}
  }

  void _syncStudentsToWebMap(List<RadarMarker> markers) {
    if (!_webControllerReady) return;
    try {
      final jsonStr = jsonEncode(markers.map((m) => {
        'anonId': m.anonId,
        'lat': m.lat,
        'lng': m.lng,
      }).toList());
      _webController.runJavaScript('window.updateStudents($jsonStr);');
    } catch (_) {}
  }

  void _flyTo(double lat, double lng, double zoom) {
    if (!_webControllerReady) return;
    try {
      _webController.runJavaScript('window.centerOn($lat, $lng, $zoom);');
    } catch (_) {}
  }

  @override
  void dispose() {
    _stopSharing(leaveServer: true, updateState: false);
    widget.canteenService.stopRadarLive();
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

  Future<void> _startSharing() async {
    if (_startingGps) return;
    setState(() {
      _startingGps = true;
      _gpsError = null;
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
        if (permission == LocationPermission.denied) {
          if (!mounted) return;
          setState(() {
            _startingGps = false;
            _gpsError = 'Permission GPS refusée.';
          });
          return;
        }
      }
      if (permission == LocationPermission.deniedForever) {
        if (!mounted) return;
        setState(() {
          _startingGps = false;
          _gpsError = 'Permission refusée définitivement. Activez-la dans les réglages Android.';
        });
        return;
      }

      final pos = await Geolocator.getCurrentPosition(
        desiredAccuracy: LocationAccuracy.bestForNavigation,
      ).timeout(const Duration(seconds: 10));

      if (!mounted) return;
      setState(() {
        _startingGps = false;
        _sharingPosition = true;
        _userPos = pos;
      });

      await _sendHeartbeat(pos);
      _syncPositionToWebMap(pos.latitude, pos.longitude, _insideCircle);

      _posSub?.cancel();
      _posSub = Geolocator.getPositionStream(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.bestForNavigation,
          distanceFilter: 3,
        ),
      ).listen((p) {
        if (!mounted) return;
        setState(() => _userPos = p);
        unawaited(_sendHeartbeat(p));
        _syncPositionToWebMap(p.latitude, p.longitude, _insideCircle);
      });

      _heartbeatTimer?.cancel();
      _heartbeatTimer = Timer.periodic(const Duration(seconds: 4), (_) {
        if (_userPos != null) {
          unawaited(_sendHeartbeat(_userPos!));
        }
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _startingGps = false;
        _gpsError = 'Erreur position GPS: $e';
      });
    }
  }

  Future<void> _sendHeartbeat(Position pos) async {
    final selected = widget.canteenService.selectedCanteen;
    try {
      final res = await widget.canteenService.sendQueueHeartbeat(
        canteenId: selected.id,
        lat: pos.latitude,
        lng: pos.longitude,
        accuracy: pos.accuracy,
        heading: pos.heading,
      );
      if (mounted && res is Map) {
        setState(() {
          _insideCircle = res['insideCircle'] == true;
          _outsideReason = res['reason']?.toString();
          if (res['distanceMeters'] != null) {
            _serverDistanceMeters = (res['distanceMeters'] as num).toInt();
          }
        });
        _syncPositionToWebMap(pos.latitude, pos.longitude, _insideCircle);
      }
    } catch (_) {}
  }

  Future<void> _stopSharing({bool leaveServer = true, bool updateState = true}) async {
    _posSub?.cancel();
    _posSub = null;
    _heartbeatTimer?.cancel();
    _heartbeatTimer = null;
    if (leaveServer) {
      final selected = widget.canteenService.selectedCanteen;
      await widget.canteenService.leaveQueueRadar(selected.id);
    }
    if (updateState && mounted) {
      setState(() {
        _sharingPosition = false;
        _userPos = null;
        _insideCircle = false;
        _serverDistanceMeters = null;
      });
    }
  }

  Future<void> _openGoogleMapsDirections(Canteen c) async {
    final url = Uri.parse(
      'https://www.google.com/maps/dir/?api=1&destination=${c.lat},${c.lng}',
    );
    try {
      await launchUrl(url, mode: LaunchMode.externalApplication);
    } catch (_) {}
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final selected = widget.canteenService.selectedCanteen;
    if (_lastCanteenId != selected.id) {
      _lastCanteenId = selected.id;
      _webController.loadHtmlString(_buildMapHtml(selected));
      if (_sharingPosition && _userPos != null) {
        unawaited(_sendHeartbeat(_userPos!));
      }
    }

    final radar = widget.canteenService.radarSnapshot;
    if (radar != null && radar.markers.isNotEmpty) {
      _syncStudentsToWebMap(radar.markers);
    }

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
    final walkingMins = liveDistanceMeters != null ? math.max(1, (liveDistanceMeters / 78.0).round()) : 1;
    final bool inside65m = _insideCircle || (liveDistanceMeters != null && liveDistanceMeters <= 65.0);

    return RefreshIndicator(
      color: AppTheme.primary,
      onRefresh: () async {
        await widget.canteenService.fetchQueueRadar(selected.id);
        await widget.canteenService.fetchAllCanteensRadarSummary();
      },
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 110),
        children: [
          // En-tête statut + sélecteur Resto U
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
            ],
          ),

          const SizedBox(height: 14),

          // Sélecteur de Resto U (Dropdown)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
            decoration: BoxDecoration(
              color: c.surface,
              borderRadius: BorderRadius.circular(20),
              border: Border.all(color: c.border),
            ),
            child: DropdownButtonHideUnderline(
              child: DropdownButton<Canteen>(
                value: selected,
                isExpanded: true,
                dropdownColor: c.surface,
                icon: const Icon(Icons.keyboard_arrow_down_rounded, color: AppTheme.primary),
                items: canteens.map((ct) {
                  return DropdownMenuItem<Canteen>(
                    value: ct,
                    child: Text(
                      ct.name,
                      style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.fg),
                    ),
                  );
                }).toList(),
                onChanged: (val) {
                  if (val != null) {
                    HapticFeedback.selectionClick();
                    widget.canteenService.selectCanteen(val);
                  }
                },
              ),
            ),
          ),

          const SizedBox(height: 14),

          // KPI Cards (3 colonnes)
          Row(
            children: [
              Expanded(
                child: _KpiCard(
                  icon: Icons.people_alt_rounded,
                  label: 'En file',
                  value: '$activeCount',
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _KpiCard(
                  icon: Icons.timer_outlined,
                  label: 'Attente',
                  value: waitLabel,
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _KpiCard(
                  icon: Icons.speed_rounded,
                  label: 'Passage',
                  value: paceLabel,
                ),
              ),
            ],
          ),

          const SizedBox(height: 16),

          // Carte Radar Haute Définition (480px)
          IosCard(
            padding: EdgeInsets.zero,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                SizedBox(
                  height: 480,
                  child: Stack(
                    children: [
                      ClipRRect(
                        borderRadius: BorderRadius.circular(26),
                        child: WebViewWidget(
                          controller: _webController,
                          gestureRecognizers: {
                            Factory<OneSequenceGestureRecognizer>(() => EagerGestureRecognizer()),
                          },
                        ),
                      ),
                      Positioned(
                        top: 12,
                        left: 12,
                        right: 12,
                        child: Row(
                          children: [
                            _MapPillBtn(
                              icon: Icons.radar_rounded,
                              label: 'Zone 65 m',
                              onTap: () {
                                HapticFeedback.lightImpact();
                                _flyTo(selected.lat, selected.lng, 18);
                              },
                            ),
                            const SizedBox(width: 8),
                            if (_sharingPosition && userPos != null) ...[
                              _MapPillBtn(
                                icon: Icons.my_location_rounded,
                                iconColor: const Color(0xFF0EA5E9),
                                label: 'Moi',
                                onTap: () {
                                  HapticFeedback.lightImpact();
                                  _flyTo(userPos.latitude, userPos.longitude, 18);
                                },
                              ),
                              const SizedBox(width: 8),
                            ],
                            _MapPillBtn(
                              icon: Icons.layers_rounded,
                              label: _satelliteMode ? 'Plan' : 'Satellite',
                              onTap: () {
                                HapticFeedback.lightImpact();
                                setState(() {
                                  _satelliteMode = !_satelliteMode;
                                  _webController.loadHtmlString(_buildMapHtml(selected));
                                });
                              },
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.all(14),
                  child: Row(
                    children: [
                      Container(
                        width: 8,
                        height: 8,
                        decoration: BoxDecoration(
                          color: inside65m ? AppTheme.success : AppTheme.primary,
                          shape: BoxShape.circle,
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          _sharingPosition
                              ? (inside65m
                                  ? 'Vous êtes dans le cercle de 65 m (${liveDistanceMeters?.round() ?? 0} m).'
                                  : 'Hors du cercle (${liveDistanceMeters?.round() ?? 0} m). ${_outsideReason ?? ""}')
                              : 'Appuyez sur "Activer ma position GPS" pour participer au radar.',
                          style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.fg),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),

          const SizedBox(height: 16),

          // Sous-onglets de navigation bas de carte
          Container(
            padding: const EdgeInsets.all(4),
            decoration: BoxDecoration(
              color: c.surface,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: c.border),
            ),
            child: Row(
              children: [
                _SubTabBtn(
                  icon: Icons.my_location_rounded,
                  label: 'Ma position',
                  active: _subTab == 0,
                  onTap: () => setState(() => _subTab = 0),
                ),
                _SubTabBtn(
                  icon: Icons.restaurant_rounded,
                  label: 'Restos U',
                  active: _subTab == 1,
                  onTap: () => setState(() => _subTab = 1),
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

          const SizedBox(height: 16),

          // Contenu du sous-onglet sélectionné
          if (_subTab == 1)
            ...canteens.map((ct) {
              final sm = summaries.where((s) => s.canteenId == ct.id).firstOrNull;
              final ac = sm?.activeCount ?? (ct.id == selected.id ? activeCount : 0);
              final wt = sm?.estimatedWaitMinutes ?? ct.waitingTimeMinutes;
              return Container(
                margin: const EdgeInsets.only(bottom: 10),
                child: IosCard(
                  padding: const EdgeInsets.all(14),
                  child: Row(
                    children: [
                      Container(
                        width: 44,
                        height: 44,
                        decoration: BoxDecoration(
                          color: AppTheme.primary.withValues(alpha: 0.12),
                          borderRadius: BorderRadius.circular(14),
                        ),
                        child: const Icon(Icons.restaurant_rounded, color: AppTheme.primary, size: 22),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              ct.name,
                              style: TextStyle(fontSize: 14, fontWeight: FontWeight.w800, color: c.fg),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              '$ac en file · ~$wt min d’attente',
                              style: TextStyle(fontSize: 12, color: c.fgSecondary),
                            ),
                          ],
                        ),
                      ),
                      TextButton(
                        onPressed: () {
                          HapticFeedback.selectionClick();
                          widget.canteenService.selectCanteen(ct);
                        },
                        child: const Text('Voir'),
                      ),
                    ],
                  ),
                ),
              );
            })
          else if (_subTab == 2)
            IosCard(
              padding: const EdgeInsets.all(16),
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
            )
          else
            IosCard(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      const Icon(Icons.my_location_rounded, color: AppTheme.primary, size: 19),
                      const SizedBox(width: 8),
                      Text(
                        'Ma position & GPS 65 m',
                        style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: c.fg),
                      ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Text(
                    'Partagez votre position GPS pour apparaître sur le radar d’affluence en temps réel et valider votre présence dans le cercle.',
                    style: TextStyle(fontSize: 13, height: 1.4, color: c.fgSecondary),
                  ),
                  const SizedBox(height: 14),
                  if (_gpsError != null)
                    Container(
                      padding: const EdgeInsets.all(12),
                      margin: const EdgeInsets.only(bottom: 12),
                      decoration: BoxDecoration(
                        color: AppTheme.danger.withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(14),
                        border: Border.all(color: AppTheme.danger.withValues(alpha: 0.3)),
                      ),
                      child: Text(
                        _gpsError!,
                        style: const TextStyle(fontSize: 12.5, color: AppTheme.danger, fontWeight: FontWeight.w600),
                      ),
                    ),
                  SizedBox(
                    height: 50,
                    child: ElevatedButton.icon(
                      onPressed: _startingGps
                          ? null
                          : _sharingPosition
                              ? () => unawaited(_stopSharing())
                              : () => unawaited(_startSharing()),
                      icon: Icon(
                        _sharingPosition ? Icons.gps_off_rounded : Icons.gps_fixed_rounded,
                        size: 18,
                      ),
                      label: Text(
                        _startingGps
                            ? 'Recherche GPS...'
                            : _sharingPosition
                                ? 'Arrêter le partage GPS'
                                : 'Activer ma position GPS',
                      ),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: _sharingPosition ? AppTheme.danger : AppTheme.primary,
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
