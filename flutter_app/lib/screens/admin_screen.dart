import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:geolocator/geolocator.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:nfc_manager/nfc_manager.dart';
import '../models/models.dart';
import '../services/admin_live_sync.dart';
import '../services/auth_service.dart';
import '../services/canteen_service.dart';
import '../services/push_service.dart';
import '../services/ticket_service.dart';
import '../theme/app_theme.dart';

class AdminScreen extends StatefulWidget {
  final AuthService authService;
  final TicketService ticketService;
  final CanteenService canteenService;
  final PushService pushService;

  const AdminScreen({
    super.key,
    required this.authService,
    required this.ticketService,
    required this.canteenService,
    required this.pushService,
  });

  @override
  State<AdminScreen> createState() => _AdminScreenState();
}

class _AdminScreenState extends State<AdminScreen> with WidgetsBindingObserver {
  int _tabIndex = 0; // 0: Tourniquet, 1: Bilan & Plats, 2: Étudiants, 3: Fraude, 4: Push FCM

  // Tourniquet (QR + Vague 10 P2P + NFC)
  int _turnstileMode = 0; // 0: Scanner QR, 1: Vague 10 P2P, 2: NFC HCE
  final MobileScannerController _scannerController = MobileScannerController(
    detectionSpeed: DetectionSpeed.normal,
  );
  final TextEditingController _manualSerialCtrl = TextEditingController();
  bool _scannerPaused = false;
  bool _isValidating = false;
  bool _nfcListening = false;
  String? _lastScannedRaw;
  DateTime? _lastScanAt;
  Map<String, dynamic>? _validationResult;

  // Vague de 10 (Peer-to-Peer sans carte)
  String _waveCode = '';
  int _waveTargetCount = 10;
  bool _waveStrictGeo = true;
  bool _waveSessionActive = false;
  List<Map<String, dynamic>> _waveEntries = [];
  double? _adminLat;
  double? _adminLng;
  Timer? _wavePollTimer;

  // Bilan & Plats
  DailyLedger? _ledger;
  bool _loadingLedger = false;
  bool _archivingLedger = false;

  // Étudiants
  final TextEditingController _studentSearchCtrl = TextEditingController();
  List<AdminStudentSummary> _students = [];
  bool _loadingStudents = false;
  Timer? _searchDebounce;

  // Alertes fraude
  List<FraudLog> _fraudLogs = [];
  bool _loadingFrauds = false;

  // Studio Notifications Push · FCM V1
  PushAdminStats? _pushStats;
  bool _loadingPushStats = false;
  bool _sendingPushBroadcast = false;
  bool _updatingAutoDaily = false;
  String? _pushError;
  PushBroadcastResult? _pushBroadcastResult;
  final TextEditingController _pushTitleCtrl = TextEditingController(
    text: 'Yako le rang, viens prendre ton ticket ! 🔥',
  );
  final TextEditingController _pushBodyCtrl = TextEditingController(
    text:
        'La marmite du CROU chauffe déjà ! Commande ton ticket à 200 F sur Programas en 2 clics et passe au tourniquet comme un boss 😎🍛',
  );
  String _pushTargetUrl = '/';

  // Synchronisation temps réel (WebSocket + rattrapage versions)
  AdminLiveSync? _liveSync;
  Timer? _liveLedgerDebounce;
  Timer? _liveStudentsDebounce;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _loadLedger();
    _loadStudents();
    _loadFrauds();
    _waveCode = _generateWaveCode();
    _liveSync = AdminLiveSync(
      api: widget.ticketService.api,
      getAdminToken: () => widget.authService.adminToken,
      getFbToken: () => widget.authService.fbIdToken,
      onLedgerChanged: _scheduleLiveLedgerRefresh,
      onFraudChanged: () => _loadFrauds(silent: true),
      onStudentsChanged: _scheduleLiveStudentsRefresh,
      onDishesChanged: () => unawaited(widget.canteenService.fetchDishes()),
      onWaveUpdate: _handleWaveSocketUpdate,
    )..start();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _liveSync?.reconnectIfNeeded();
      unawaited(_loadLedger(silent: true));
    }
  }

  void _scheduleLiveLedgerRefresh() {
    _liveLedgerDebounce?.cancel();
    _liveLedgerDebounce = Timer(const Duration(milliseconds: 220), () {
      if (mounted) unawaited(_loadLedger(silent: true));
    });
  }

  void _scheduleLiveStudentsRefresh() {
    _liveStudentsDebounce?.cancel();
    _liveStudentsDebounce = Timer(const Duration(milliseconds: 450), () {
      if (mounted) unawaited(_loadStudents(null, true));
    });
  }

  String _generateWaveCode() {
    final rng = math.Random.secure();
    return (1000 + rng.nextInt(9000)).toString();
  }

  void _handleWaveSocketUpdate(Map<String, dynamic> payload) {
    final code = (payload['sessionCode'] ?? '').toString().trim().toUpperCase();
    if (code != _waveCode) return;
    final rawEntries = payload['entries'];
    if (rawEntries is List && mounted) {
      setState(() {
        _waveEntries = rawEntries
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList();
      });
      final latest = payload['latestEntry'];
      if (latest is Map && latest['status'] != 'valid') {
        HapticFeedback.heavyImpact();
      } else {
        HapticFeedback.lightImpact();
      }
      _scheduleLiveLedgerRefresh();
    }
  }

  Future<void> _captureAdminGpsForWave() async {
    try {
      final enabled = await Geolocator.isLocationServiceEnabled();
      if (!enabled) return;
      var perm = await Geolocator.checkPermission();
      if (perm == LocationPermission.denied) {
        perm = await Geolocator.requestPermission();
      }
      if (perm == LocationPermission.denied || perm == LocationPermission.deniedForever) {
        return;
      }
      final pos = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.high,
          timeLimit: Duration(seconds: 6),
        ),
      );
      if (mounted) {
        _adminLat = pos.latitude;
        _adminLng = pos.longitude;
        unawaited(_syncWaveSession());
      }
    } catch (_) {}
  }

  Future<void> _syncWaveSession({bool reset = false}) async {
    if (!mounted) return;
    try {
      final res = await widget.ticketService.registerTurnstileP2pSession(
        sessionCode: _waveCode,
        targetCount: _waveTargetCount,
        strictGeo: _waveStrictGeo,
        adminLat: _adminLat,
        adminLng: _adminLng,
        active: true,
        reset: reset,
      );
      if (!mounted) return;
      final sess = res['session'];
      setState(() {
        _waveSessionActive = res['success'] == true;
        if (sess is Map && sess['entries'] is List) {
          _waveEntries = (sess['entries'] as List<dynamic>)
              .whereType<Map>()
              .map((e) => Map<String, dynamic>.from(e))
              .toList();
        }
      });
    } catch (_) {}
  }

  void _startWaveMode() {
    _wavePollTimer?.cancel();
    unawaited(_captureAdminGpsForWave());
    unawaited(_syncWaveSession());
    _wavePollTimer = Timer.periodic(const Duration(milliseconds: 2500), (_) {
      if (mounted && _tabIndex == 0 && _turnstileMode == 1) {
        unawaited(_syncWaveSession());
      }
    });
  }

  void _stopWaveMode() {
    _wavePollTimer?.cancel();
    _wavePollTimer = null;
    if (_waveSessionActive) {
      _waveSessionActive = false;
      unawaited(widget.ticketService.registerTurnstileP2pSession(
        sessionCode: _waveCode,
        active: false,
      ));
    }
  }

  Future<void> _startNewWave() async {
    HapticFeedback.mediumImpact();
    final oldCode = _waveCode;
    final nextCode = _generateWaveCode();
    setState(() {
      _waveCode = nextCode;
      _waveEntries = [];
    });
    unawaited(widget.ticketService.registerTurnstileP2pSession(
      sessionCode: oldCode,
      active: false,
    ));
    await _syncWaveSession(reset: true);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _stopWaveMode();
    _liveSync?.dispose();
    _liveLedgerDebounce?.cancel();
    _liveStudentsDebounce?.cancel();
    _searchDebounce?.cancel();
    _manualSerialCtrl.dispose();
    _studentSearchCtrl.dispose();
    _pushTitleCtrl.dispose();
    _pushBodyCtrl.dispose();
    _scannerController.dispose();
    if (_nfcListening) {
      NfcManager.instance.stopSession().catchError((_) {});
    }
    super.dispose();
  }

  Future<void> _loadLedger({bool silent = false}) async {
    if (!silent) {
      setState(() => _loadingLedger = true);
    }
    final ledger = await widget.ticketService.fetchAdminLedger();
    if (mounted) {
      setState(() {
        if (ledger != null) {
          _ledger = ledger;
        }
        _loadingLedger = false;
      });
    }
  }

  Future<void> _loadStudents([String? query, bool silent = false]) async {
    if (!silent) {
      setState(() => _loadingStudents = true);
    }
    final list = await widget.ticketService.fetchAdminStudents(
      query: query ?? _studentSearchCtrl.text,
    );
    if (mounted) {
      setState(() {
        _students = list;
        _loadingStudents = false;
      });
    }
  }

  Future<void> _loadFrauds({bool silent = false}) async {
    if (!silent) {
      setState(() => _loadingFrauds = true);
    }
    final logs = await widget.ticketService.fetchAdminFraudLogs();
    if (mounted) {
      setState(() {
        _fraudLogs = logs;
        _loadingFrauds = false;
      });
    }
  }

  Future<void> _validatePayload({String? rawInput, String? badgeMatricule}) async {
    if (_isValidating) return;
    setState(() => _isValidating = true);

    try {
      final res = await widget.ticketService.validateTicketAtTurnstile(
        rawInput: rawInput,
        badgeMatricule: badgeMatricule,
      );
      if (mounted) {
        setState(() {
          _validationResult = res;
        });
        if (res['status'] == 'valid') {
          _loadLedger();
          _loadStudents();
        } else if (res['status'] == 'fraud_detected' || res['status'] == 'used') {
          _loadFrauds();
        }
      }
    } finally {
      if (mounted) {
        setState(() => _isValidating = false);
      }
    }
  }

  void _onQrDetected(BarcodeCapture capture) {
    if (_scannerPaused || _isValidating) return;
    final raw = capture.barcodes.isNotEmpty ? capture.barcodes.first.rawValue : null;
    if (raw == null || raw.trim().isEmpty) return;

    final now = DateTime.now();
    if (_lastScannedRaw == raw &&
        _lastScanAt != null &&
        now.difference(_lastScanAt!).inMilliseconds < 2500) {
      return;
    }

    _lastScannedRaw = raw;
    _lastScanAt = now;
    _validatePayload(rawInput: raw.trim());
  }

  String _extractNdefText(NdefMessage message) {
    for (final record in message.records) {
      final payload = record.payload;
      if (payload.isEmpty) continue;
      if (record.typeNameFormat == NdefTypeNameFormat.nfcWellknown &&
          record.type.length == 1 &&
          record.type.first == 0x54) {
        final langLen = payload.first & 0x3F;
        if (payload.length > 1 + langLen) {
          return utf8.decode(payload.sublist(1 + langLen), allowMalformed: true).trim();
        }
      }
      final raw = utf8.decode(payload, allowMalformed: true).trim();
      if (raw.isNotEmpty) return raw;
    }
    return '';
  }

  Future<void> _toggleNfcReader() async {
    if (_nfcListening) {
      await NfcManager.instance.stopSession().catchError((_) {});
      if (mounted) setState(() => _nfcListening = false);
      return;
    }

    final available = await NfcManager.instance.isAvailable();
    if (!mounted) return;
    if (!available) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('NFC indisponible ou désactivé sur ce terminal.'),
          backgroundColor: AppTheme.danger,
        ),
      );
      return;
    }

    setState(() => _nfcListening = true);
    try {
      await NfcManager.instance.startSession(
        onDiscovered: (NfcTag tag) async {
          try {
            final ndef = Ndef.from(tag);
            NdefMessage? msg = ndef?.cachedMessage;
            if (msg == null && ndef != null) {
              msg = await ndef.read();
            }
            if (msg == null) {
              throw Exception('Tag NFC vide ou non NDEF.');
            }
            final extracted = _extractNdefText(msg);
            if (extracted.isEmpty) {
              throw Exception('Aucune donnée étudiant sur ce sticker NFC.');
            }
            final upper = extracted.toUpperCase();
            if (upper.startsWith('MAT:')) {
              await _validatePayload(badgeMatricule: upper.substring(4).trim());
            } else {
              await _validatePayload(rawInput: extracted);
            }
          } catch (e) {
            if (mounted) {
              ScaffoldMessenger.of(context).showSnackBar(
                SnackBar(
                  content: Text('Erreur lecture NFC: $e'),
                  backgroundColor: AppTheme.danger,
                ),
              );
            }
          }
        },
      );
    } catch (e) {
      if (mounted) {
        setState(() => _nfcListening = false);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Impossible de démarrer le lecteur NFC: $e'),
            backgroundColor: AppTheme.danger,
          ),
        );
      }
    }
  }

  Future<void> _openArchivesSheet() async {
    final c = context.pColors;
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: c.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
      ),
      builder: (ctx) => DraggableScrollableSheet(
        initialChildSize: 0.62,
        minChildSize: 0.4,
        maxChildSize: 0.9,
        expand: false,
        builder: (ctx, scrollCtrl) => FutureBuilder<({DailyLedger? ledger, List<DailyLedger> archives})>(
          future: widget.ticketService.fetchAdminLedgerWithArchives(),
          builder: (ctx, snap) {
            final archives = snap.data?.archives ?? const <DailyLedger>[];
            return Padding(
              padding: const EdgeInsets.fromLTRB(20, 14, 20, 20),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Center(
                    child: Container(
                      width: 38,
                      height: 4,
                      decoration: BoxDecoration(
                        color: c.fgSecondary.withValues(alpha: 0.3),
                        borderRadius: BorderRadius.circular(2),
                      ),
                    ),
                  ),
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      const Icon(Icons.history_rounded, color: AppTheme.primary),
                      const SizedBox(width: 8),
                      Text(
                        'Archives Quotidiennes',
                        style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800, color: c.fg),
                      ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  if (snap.connectionState == ConnectionState.waiting)
                    const Expanded(child: Center(child: CircularProgressIndicator()))
                  else if (archives.isEmpty)
                    Expanded(
                      child: Center(
                        child: Text(
                          'Aucune journée clôturée archivée pour le moment.',
                          style: TextStyle(color: c.fgSecondary, fontWeight: FontWeight.w600),
                        ),
                      ),
                    )
                  else
                    Expanded(
                      child: ListView.builder(
                        controller: scrollCtrl,
                        itemCount: archives.length,
                        itemBuilder: (ctx, i) {
                          final a = archives[i];
                          return Container(
                            margin: const EdgeInsets.only(bottom: 10),
                            padding: const EdgeInsets.all(14),
                            decoration: BoxDecoration(
                              color: c.bg,
                              borderRadius: BorderRadius.circular(16),
                              border: Border.all(color: c.border),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                  children: [
                                    Text(
                                      a.formattedDate.isNotEmpty ? a.formattedDate : a.date,
                                      style: TextStyle(fontWeight: FontWeight.w800, color: c.fg),
                                    ),
                                    Text(
                                      '${_formatFcfa(a.revenueCollected)} FCFA',
                                      style: const TextStyle(
                                        fontWeight: FontWeight.w900,
                                        color: AppTheme.primary,
                                      ),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 6),
                                Text(
                                  'Vendus : ${a.totalTicketsSold}  •  Validés : ${a.mealsValidated}  •  Circulation : ${a.ticketsInCirculation}',
                                  style: TextStyle(fontSize: 12, color: c.fgSecondary, fontWeight: FontWeight.w600),
                                ),
                              ],
                            ),
                          );
                        },
                      ),
                    ),
                ],
              ),
            );
          },
        ),
      ),
    );
  }

  String _formatFcfa(int amount) {
    final s = amount.toString();
    final buf = StringBuffer();
    for (var i = 0; i < s.length; i++) {
      if (i > 0 && (s.length - i) % 3 == 0) buf.write(' ');
      buf.write(s[i]);
    }
    return buf.toString();
  }

  Future<void> _archiveToday() async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Clôturer le service du jour ?'),
        content: const Text(
          'Les totaux actuels seront archivés dans daily_archives et les compteurs du jour repartiront à zéro.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Annuler'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Clôturer'),
          ),
        ],
      ),
    );
    if (confirm != true) return;

    setState(() => _archivingLedger = true);
    final fresh = await widget.ticketService.archiveTodayLedger();
    if (mounted) {
      setState(() {
        if (fresh != null) _ledger = fresh;
        _archivingLedger = false;
      });
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            fresh != null
                ? 'Service clôturé et archivé avec succès.'
                : 'Impossible d\'archiver le registre.',
          ),
          backgroundColor: fresh != null ? AppTheme.success : AppTheme.danger,
        ),
      );
    }
  }

  Future<void> _openDishEditor([Dish? existing]) async {
    final nameCtrl = TextEditingController(text: existing?.name ?? '');
    final descCtrl = TextEditingController(text: existing?.description ?? '');
    final imageCtrl = TextEditingController(text: existing?.imageUrl ?? '');
    String mealType = existing?.mealType ?? 'dejeuner';
    bool isAvailable = existing?.isAvailable ?? true;

    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
      ),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModalState) => Padding(
          padding: EdgeInsets.only(
            left: 20,
            right: 20,
            top: 20,
            bottom: MediaQuery.of(ctx).viewInsets.bottom + 24,
          ),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  existing == null ? 'Nouveau plat au menu' : 'Modifier le plat',
                  style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 16),
                TextField(
                  controller: nameCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Nom du plat',
                    hintText: 'Ex: Riz gras au poulet braisé',
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: descCtrl,
                  maxLines: 2,
                  decoration: const InputDecoration(
                    labelText: 'Description / Accompagnements',
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: imageCtrl,
                  decoration: const InputDecoration(
                    labelText: 'URL photo du plat (optionnel)',
                  ),
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: ChoiceChip(
                        label: const Text('Déjeuner (Midi)'),
                        selected: mealType == 'dejeuner',
                        onSelected: (_) => setModalState(() => mealType = 'dejeuner'),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: ChoiceChip(
                        label: const Text('Dîner (Soir)'),
                        selected: mealType == 'diner',
                        onSelected: (_) => setModalState(() => mealType = 'diner'),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text(
                    'Plat disponible à la vente',
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                  ),
                  value: isAvailable,
                  activeTrackColor: AppTheme.primary,
                  onChanged: (v) => setModalState(() => isAvailable = v),
                ),
                const SizedBox(height: 16),
                ElevatedButton(
                  onPressed: () async {
                    if (nameCtrl.text.trim().isEmpty) return;
                    final id = existing?.id ??
                        'dish_${DateTime.now().millisecondsSinceEpoch}';
                    final res = await widget.canteenService.saveDishAdmin(
                      id: id,
                      name: nameCtrl.text.trim(),
                      description: descCtrl.text.trim(),
                      mealType: mealType,
                      imageUrl: imageCtrl.text.trim(),
                      isAvailable: isAvailable,
                    );
                    if (ctx.mounted) {
                      Navigator.pop(ctx, res['success'] == true);
                    }
                  },
                  child: const Text('Enregistrer le plat (200 FCFA)'),
                ),
              ],
            ),
          ),
        ),
      ),
    );

    nameCtrl.dispose();
    descCtrl.dispose();
    imageCtrl.dispose();

    if (saved == true && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Menu CROU mis à jour en temps réel !'),
          backgroundColor: AppTheme.success,
        ),
      );
    }
  }

  Future<void> _grantTicketsDialog(AdminStudentSummary student) async {
    int qty = 2;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          title: Text('Attribuer des tickets à ${student.displayName}'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                'Matricule : ${student.matricule}',
                style: const TextStyle(fontSize: 12, color: AppTheme.textSecondaryLight),
              ),
              const SizedBox(height: 16),
              Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  IconButton.filledTonal(
                    onPressed: qty > 1 ? () => setDialogState(() => qty--) : null,
                    icon: const Icon(Icons.remove),
                  ),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 20),
                    child: Text(
                      '$qty',
                      style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w900),
                    ),
                  ),
                  IconButton.filledTonal(
                    onPressed: qty < 30 ? () => setDialogState(() => qty++) : null,
                    icon: const Icon(Icons.add),
                  ),
                ],
              ),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('Annuler'),
            ),
            ElevatedButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: Text('Créditer $qty ticket(s)'),
            ),
          ],
        ),
      ),
    );

    if (confirmed != true) return;
    final res = await widget.ticketService.adminStudentAction({
      'action': 'grant_tickets',
      'matricule': student.matricule,
      'quantity': qty,
    });
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          (res['message'] ?? res['error'] ?? 'Opération terminée.').toString(),
        ),
        backgroundColor: res['success'] == true ? AppTheme.success : AppTheme.danger,
      ),
    );
    if (res['success'] == true) {
      _loadStudents();
      _loadLedger();
    }
  }

  Future<void> _resetStudentPasswordDialog(AdminStudentSummary student) async {
    final passCtrl = TextEditingController();
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Nouveau mot de passe (${student.matricule})'),
        content: TextField(
          controller: passCtrl,
          obscureText: true,
          decoration: const InputDecoration(
            labelText: 'Mot de passe temporaire (min. 4 car.)',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Annuler'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Valider'),
          ),
        ],
      ),
    );

    final newPass = passCtrl.text.trim();
    passCtrl.dispose();
    if (confirmed != true || newPass.length < 4) return;

    final res = await widget.ticketService.adminStudentAction({
      'action': 'reset_password',
      'matricule': student.matricule,
      'newPassword': newPass,
    });
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text((res['message'] ?? res['error'] ?? '').toString()),
        backgroundColor: res['success'] == true ? AppTheme.success : AppTheme.danger,
      ),
    );
  }

  Future<void> _unblockOrResetPin(AdminStudentSummary student) async {
    final res = await widget.ticketService.adminStudentAction({
      'action': 'reset_pin',
      'matricule': student.matricule,
      'resetPin': true,
    });
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text((res['message'] ?? res['error'] ?? '').toString()),
        backgroundColor: res['success'] == true ? AppTheme.success : AppTheme.danger,
      ),
    );
    if (res['success'] == true) _loadStudents();
  }

  Future<void> _deleteStudent(AdminStudentSummary student) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Supprimer ce compte étudiant ?'),
        content: Text(
          'Action définitive pour ${student.displayName} (${student.matricule}).',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Annuler'),
          ),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: AppTheme.danger),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Supprimer'),
          ),
        ],
      ),
    );
    if (ok != true) return;

    var res = await widget.ticketService.adminStudentAction({
      'action': 'delete_student',
      'matricule': student.matricule,
    });

    if (res['requiresForce'] == true && mounted) {
      final force = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Tickets encore actifs !'),
          content: Text((res['error'] ?? 'Forcer la suppression ?').toString()),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('Annuler'),
            ),
            ElevatedButton(
              style: ElevatedButton.styleFrom(backgroundColor: AppTheme.danger),
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Forcer la suppression'),
            ),
          ],
        ),
      );
      if (force == true) {
        res = await widget.ticketService.adminStudentAction({
          'action': 'delete_student',
          'matricule': student.matricule,
          'forceDelete': true,
        });
      } else {
        return;
      }
    }

    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          (res['message'] ?? res['error'] ?? 'Compte supprimé.').toString(),
        ),
        backgroundColor: res['success'] == true ? AppTheme.success : AppTheme.danger,
      ),
    );
    if (res['success'] == true) _loadStudents();
  }

  void _confirmAdminLogout(BuildContext context) {
    final c = context.pColors;
    showModalBottomSheet(
      context: context,
      backgroundColor: c.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
      ),
      builder: (ctx) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 20, 20, 24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                'Se déconnecter ?',
                style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: c.fg),
              ),
              const SizedBox(height: 18),
              SizedBox(
                width: double.infinity,
                height: 48,
                child: FilledButton(
                  style: FilledButton.styleFrom(backgroundColor: AppTheme.danger),
                  onPressed: () {
                    Navigator.pop(ctx);
                    widget.authService.logout();
                  },
                  child: const Text('Se déconnecter'),
                ),
              ),
              const SizedBox(height: 10),
              SizedBox(
                width: double.infinity,
                height: 48,
                child: TextButton(
                  onPressed: () => Navigator.pop(ctx),
                  child: const Text('Annuler'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return Scaffold(
      backgroundColor: c.bg,
      appBar: AppBar(
        backgroundColor: c.surface,
        foregroundColor: c.fg,
        elevation: 0,
        surfaceTintColor: Colors.transparent,
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(1),
          child: Container(height: 1, color: c.border),
        ),
        title: Row(
          children: [
            ClipRRect(
              borderRadius: BorderRadius.circular(10),
              child: Image.asset(
                'assets/images/programas_logo.png',
                width: 34,
                height: 34,
                fit: BoxFit.cover,
                errorBuilder: (_, __, ___) => Container(
                  width: 34,
                  height: 34,
                  decoration: BoxDecoration(
                    color: AppTheme.primary,
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: const Icon(Icons.admin_panel_settings, color: Colors.white, size: 18),
                ),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Administration CROU-K',
                    style: TextStyle(color: c.fg, fontSize: 15.5, fontWeight: FontWeight.w800),
                  ),
                  Text(
                    widget.authService.currentUser?.displayName ?? 'UPGC Korhogo',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: c.fgSecondary, fontSize: 11.5, fontWeight: FontWeight.w600),
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'Actualiser',
            onPressed: () {
              _loadLedger();
              _loadStudents();
              _loadFrauds();
              unawaited(_loadPushStats(force: true));
              widget.canteenService.refreshAll();
            },
            icon: Icon(Icons.refresh_rounded, color: c.fg),
          ),
          IconButton(
            tooltip: 'Déconnexion',
            onPressed: () => _confirmAdminLogout(context),
            icon: const Icon(Icons.logout_rounded, color: AppTheme.danger),
          ),
        ],
      ),
      body: IndexedStack(
        index: _tabIndex,
        children: [
          _buildTurnstileTab(),
          _buildLedgerAndMenuTab(),
          _buildStudentsTab(),
          _buildFraudLogsTab(),
          _buildPushStudioTab(),
        ],
      ),
      bottomNavigationBar: NavigationBar(
        backgroundColor: c.surface,
        selectedIndex: _tabIndex,
        onDestinationSelected: (idx) {
          setState(() => _tabIndex = idx);
          if (idx == 1) {
            unawaited(_loadLedger(silent: true));
          } else if (idx == 3) {
            unawaited(_loadFrauds(silent: true));
          } else if (idx == 4) {
            unawaited(_loadPushStats());
          }
          if (idx == 0 && _turnstileMode == 1) {
            _startWaveMode();
          } else if (idx != 0) {
            _stopWaveMode();
          }
        },
        indicatorColor: AppTheme.primary.withValues(alpha: 0.14),
        destinations: [
          const NavigationDestination(
            icon: Icon(Icons.qr_code_scanner_outlined),
            selectedIcon: Icon(Icons.qr_code_scanner, color: AppTheme.primary),
            label: 'Tourniquet',
          ),
          const NavigationDestination(
            icon: Icon(Icons.assessment_outlined),
            selectedIcon: Icon(Icons.assessment, color: AppTheme.primary),
            label: 'Bilan & Plats',
          ),
          const NavigationDestination(
            icon: Icon(Icons.groups_outlined),
            selectedIcon: Icon(Icons.groups, color: AppTheme.primary),
            label: 'Étudiants',
          ),
          NavigationDestination(
            icon: Badge(
              isLabelVisible: _fraudLogs.isNotEmpty,
              label: Text('${_fraudLogs.length}'),
              child: const Icon(Icons.shield_outlined),
            ),
            selectedIcon: const Icon(Icons.shield, color: AppTheme.danger),
            label: 'Fraudes',
          ),
          const NavigationDestination(
            icon: Icon(Icons.notifications_outlined),
            selectedIcon: Icon(Icons.notifications_active_rounded, color: AppTheme.primary),
            label: 'Push',
          ),
        ],
      ),
    );
  }

  Widget _buildTurnstileTab() {
    final c = context.pColors;
    final result = _validationResult;
    final status = (result?['status'] ?? '').toString();
    final isSuccess = status == 'valid';
    final coords = result?['studentCoordinates'] is Map
        ? Map<String, dynamic>.from(result!['studentCoordinates'])
        : null;

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        // Sélecteur 3 modes identique PWA : Scanner QR | Vague 10 P2P | NFC HCE
        Container(
          padding: const EdgeInsets.all(4),
          decoration: BoxDecoration(
            color: c.surface,
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: c.border),
          ),
          child: Row(
            children: [
              _TurnstileModePill(
                icon: Icons.qr_code_scanner_rounded,
                label: 'Scanner QR',
                active: _turnstileMode == 0,
                onTap: () {
                  _stopWaveMode();
                  setState(() => _turnstileMode = 0);
                },
              ),
              _TurnstileModePill(
                icon: Icons.groups_rounded,
                label: 'Vague 10 P2P',
                active: _turnstileMode == 1,
                onTap: () {
                  setState(() => _turnstileMode = 1);
                  _startWaveMode();
                },
              ),
              _TurnstileModePill(
                icon: Icons.nfc_rounded,
                label: 'NFC HCE',
                active: _turnstileMode == 2,
                onTap: () {
                  _stopWaveMode();
                  setState(() => _turnstileMode = 2);
                },
              ),
            ],
          ),
        ),
        const SizedBox(height: 14),

        if (_turnstileMode == 0)
          Container(
            height: 280,
            decoration: BoxDecoration(
              color: Colors.black,
              borderRadius: BorderRadius.circular(22),
              border: Border.all(
                color: isSuccess
                    ? AppTheme.success
                    : result != null
                        ? AppTheme.danger
                        : c.border,
                width: 2.5,
              ),
            ),
            clipBehavior: Clip.antiAlias,
            child: Stack(
              fit: StackFit.expand,
              children: [
                if (!_scannerPaused)
                  MobileScanner(
                    controller: _scannerController,
                    onDetect: _onQrDetected,
                  )
                else
                  const Center(
                    child: Text(
                      'Scanner en pause',
                      style: TextStyle(color: Colors.white70, fontWeight: FontWeight.w700),
                    ),
                  ),
                Positioned(
                  top: 10,
                  left: 12,
                  right: 12,
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                        decoration: BoxDecoration(
                          color: Colors.black.withValues(alpha: 0.65),
                          borderRadius: BorderRadius.circular(20),
                        ),
                        child: const Text(
                          'Tourniquet QR',
                          style: TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w700),
                        ),
                      ),
                      Row(
                        children: [
                          IconButton.filled(
                            style: IconButton.styleFrom(
                              backgroundColor: Colors.black.withValues(alpha: 0.65),
                            ),
                            onPressed: () => _scannerController.toggleTorch(),
                            icon: const Icon(Icons.flash_on, color: Colors.white, size: 18),
                          ),
                          const SizedBox(width: 6),
                          IconButton.filled(
                            style: IconButton.styleFrom(
                              backgroundColor: Colors.black.withValues(alpha: 0.65),
                            ),
                            onPressed: () {
                              setState(() => _scannerPaused = !_scannerPaused);
                            },
                            icon: Icon(
                              _scannerPaused ? Icons.play_arrow : Icons.pause,
                              color: Colors.white,
                              size: 18,
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
                if (_isValidating)
                  Container(
                    color: Colors.black.withValues(alpha: 0.55),
                    child: const Center(
                      child: CircularProgressIndicator(color: AppTheme.primary),
                    ),
                  ),
              ],
            ),
          )
        else if (_turnstileMode == 1)
          _buildWave10P2pPanel(c)
        else
          Container(
            padding: const EdgeInsets.all(20),
            decoration: BoxDecoration(
              color: c.surface,
              borderRadius: BorderRadius.circular(22),
              border: Border.all(color: c.border),
            ),
            child: Column(
              children: [
                Container(
                  width: 64,
                  height: 64,
                  decoration: BoxDecoration(
                    color: (_nfcListening ? AppTheme.success : AppTheme.primary).withValues(alpha: 0.14),
                    shape: BoxShape.circle,
                  ),
                  child: Icon(
                    Icons.nfc_rounded,
                    size: 32,
                    color: _nfcListening ? AppTheme.success : AppTheme.primary,
                  ),
                ),
                const SizedBox(height: 12),
                Text(
                  _nfcListening ? 'Lecteur NFC actif' : 'Validation NFC sans contact',
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: c.fg),
                ),
                const SizedBox(height: 6),
                Text(
                  'Approchez le dos du téléphone étudiant (mode HCE actif) pour débiter un ticket.',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 12.5, color: c.fgSecondary),
                ),
                const SizedBox(height: 14),
                SizedBox(
                  width: double.infinity,
                  height: 48,
                  child: ElevatedButton.icon(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: _nfcListening ? AppTheme.success : AppTheme.primary,
                      foregroundColor: Colors.white,
                    ),
                    onPressed: _toggleNfcReader,
                    icon: Icon(_nfcListening ? Icons.stop_circle_outlined : Icons.contactless_rounded),
                    label: Text(_nfcListening ? 'Arrêter le lecteur NFC' : 'Activer lecteur NFC'),
                  ),
                ),
              ],
            ),
          ),

        const SizedBox(height: 14),

        // Saisie Manuelle ("Code Guichet")
        Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            color: c.surface,
            borderRadius: BorderRadius.circular(18),
            border: Border.all(color: c.border),
          ),
          child: Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _manualSerialCtrl,
                  textCapitalization: TextCapitalization.characters,
                  decoration: const InputDecoration(
                    labelText: 'Code guichet (Ticket ou Matricule)',
                    hintText: 'CROUK-2026-123456',
                    isDense: true,
                  ),
                ),
              ),
              const SizedBox(width: 10),
              SizedBox(
                height: 48,
                child: ElevatedButton(
                  onPressed: _isValidating
                      ? null
                      : () {
                          final txt = _manualSerialCtrl.text.trim();
                          if (txt.isEmpty) return;
                          if (txt.toUpperCase().startsWith('CROUK-')) {
                            _validatePayload(rawInput: txt);
                          } else {
                            _validatePayload(badgeMatricule: txt);
                          }
                        },
                  child: const Text('Valider'),
                ),
              ),
            ],
          ),
        ),

        if (result != null) ...[
          const SizedBox(height: 14),
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: isSuccess ? const Color(0xFFECFDF5) : const Color(0xFFFEF2F2),
              borderRadius: BorderRadius.circular(18),
              border: Border.all(
                color: isSuccess ? AppTheme.success : AppTheme.danger,
                width: 1.5,
              ),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(
                      isSuccess ? Icons.check_circle : Icons.gpp_bad,
                      color: isSuccess ? AppTheme.success : AppTheme.danger,
                      size: 24,
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        isSuccess ? 'PASSAGE ACCORDÉ' : 'PASSAGE REFUSÉ ($status)',
                        style: TextStyle(
                          fontSize: 14.5,
                          fontWeight: FontWeight.w900,
                          color: isSuccess ? AppTheme.secondaryGreen : AppTheme.danger,
                        ),
                      ),
                    ),
                    IconButton(
                      onPressed: () => setState(() => _validationResult = null),
                      icon: const Icon(Icons.close, size: 18),
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                Text(
                  (result['message'] ?? '').toString(),
                  style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: Color(0xFF111827)),
                ),
                if (coords != null) ...[
                  const Divider(height: 18),
                  Row(
                    children: [
                      CircleAvatar(
                        radius: 21,
                        backgroundColor: AppTheme.primary.withValues(alpha: 0.15),
                        backgroundImage: (coords['photoURL'] ?? '').toString().isNotEmpty
                            ? NetworkImage(coords['photoURL'].toString())
                            : null,
                        child: (coords['photoURL'] ?? '').toString().isEmpty
                            ? const Icon(Icons.person, color: AppTheme.primary)
                            : null,
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              (coords['displayName'] ?? 'Étudiant UPGC').toString(),
                              style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14, color: Color(0xFF111827)),
                            ),
                            Text(
                              '${coords['matricule'] ?? ''} • ${coords['campus'] ?? 'UPGC'}',
                              style: const TextStyle(fontSize: 12, color: Color(0xFF4B5563)),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ],
              ],
            ),
          ),
        ],
      ],
    );
  }

  Widget _buildWave10P2pPanel(ProgramasColors c) {
    final validEntries = _waveEntries.where((e) => e['status'] == 'valid').toList();
    final badEntries = _waveEntries.where((e) => e['status'] != 'valid').toList();
    final missingCnt = math.max(0, _waveTargetCount - validEntries.length);
    final isComplete = missingCnt == 0;

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: const Color(0xFF0F172A),
        borderRadius: BorderRadius.circular(22),
        border: Border.all(color: const Color(0xFF1E293B)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    _waveSessionActive ? 'CODE VAGUE' : 'CONNEXION...',
                    style: const TextStyle(
                      fontSize: 10.5,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 1.0,
                      color: Color(0xFF94A3B8),
                    ),
                  ),
                  Text(
                    _waveCode,
                    style: const TextStyle(
                      fontSize: 28,
                      fontWeight: FontWeight.w900,
                      letterSpacing: 5,
                      color: Colors.white,
                    ),
                  ),
                ],
              ),
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                    decoration: BoxDecoration(
                      color: isComplete
                          ? AppTheme.success.withValues(alpha: 0.25)
                          : Colors.white.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(
                        color: isComplete
                            ? AppTheme.success.withValues(alpha: 0.5)
                            : Colors.white.withValues(alpha: 0.15),
                      ),
                    ),
                    child: Text(
                      '${validEntries.length} / $_waveTargetCount validés',
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w800,
                        color: isComplete ? const Color(0xFF6EE7B7) : Colors.white,
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  ElevatedButton.icon(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: AppTheme.primary,
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                      minimumSize: Size.zero,
                    ),
                    onPressed: _startNewWave,
                    icon: const Icon(Icons.refresh_rounded, size: 15),
                    label: const Text('Nouvelle', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w800)),
                  ),
                ],
              ),
            ],
          ),
          const SizedBox(height: 10),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Row(
                children: [
                  const Text('Groupe : ', style: TextStyle(color: Color(0xFF94A3B8), fontSize: 12)),
                  for (final n in [5, 10, 15])
                    Padding(
                      padding: const EdgeInsets.only(right: 4),
                      child: InkWell(
                        borderRadius: BorderRadius.circular(8),
                        onTap: () {
                          setState(() => _waveTargetCount = n);
                          unawaited(_syncWaveSession());
                        },
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                          decoration: BoxDecoration(
                            color: _waveTargetCount == n ? Colors.white : Colors.white.withValues(alpha: 0.08),
                            borderRadius: BorderRadius.circular(8),
                          ),
                          child: Text(
                            '$n',
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.w800,
                              color: _waveTargetCount == n ? Colors.black : Colors.white,
                            ),
                          ),
                        ),
                      ),
                    ),
                ],
              ),
              InkWell(
                borderRadius: BorderRadius.circular(10),
                onTap: () {
                  setState(() => _waveStrictGeo = !_waveStrictGeo);
                  unawaited(_syncWaveSession());
                },
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                  decoration: BoxDecoration(
                    color: _waveStrictGeo
                        ? AppTheme.success.withValues(alpha: 0.2)
                        : Colors.white.withValues(alpha: 0.08),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(
                      color: _waveStrictGeo
                          ? AppTheme.success.withValues(alpha: 0.45)
                          : Colors.white.withValues(alpha: 0.15),
                    ),
                  ),
                  child: Text(
                    _waveStrictGeo ? 'GPS strict (65 m)' : 'GPS souple',
                    style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w700),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
            decoration: BoxDecoration(
              color: isComplete
                  ? AppTheme.success.withValues(alpha: 0.18)
                  : AppTheme.warning.withValues(alpha: 0.16),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Text(
              isComplete
                  ? 'Vague complète ($_waveTargetCount/$_waveTargetCount). Le groupe peut passer.'
                  : 'En attente : $missingCnt personne${missingCnt > 1 ? "s" : ""} n’a pas encore validé.',
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w700,
                color: isComplete ? const Color(0xFF6EE7B7) : const Color(0xFFFCD34D),
              ),
            ),
          ),
          if (badEntries.isNotEmpty) ...[
            const SizedBox(height: 10),
            for (final b in badEntries)
              Container(
                margin: const EdgeInsets.only(bottom: 6),
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: BoxDecoration(
                  color: AppTheme.danger.withValues(alpha: 0.22),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: AppTheme.danger.withValues(alpha: 0.5)),
                ),
                child: Row(
                  children: [
                    const Icon(Icons.error_outline_rounded, color: Color(0xFFFCA5A5), size: 18),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '${b['displayName'] ?? 'Étudiant'} (${b['matricule'] ?? ''})',
                            style: const TextStyle(color: Colors.white, fontSize: 12.5, fontWeight: FontWeight.w800),
                          ),
                          Text(
                            (b['message'] ?? 'Aucun ticket valide').toString(),
                            style: const TextStyle(color: Color(0xFFFCA5A5), fontSize: 11.5, fontWeight: FontWeight.w600),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
          ],
          if (validEntries.isNotEmpty) ...[
            const SizedBox(height: 10),
            for (final v in validEntries.take(15))
              Container(
                margin: const EdgeInsets.only(bottom: 6),
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: 0.07),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Row(
                  children: [
                    Container(
                      width: 24,
                      height: 24,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: AppTheme.success.withValues(alpha: 0.25),
                        shape: BoxShape.circle,
                      ),
                      child: Text(
                        '${v['rank'] ?? '✓'}',
                        style: const TextStyle(color: Color(0xFF6EE7B7), fontSize: 11, fontWeight: FontWeight.w800),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            (v['displayName'] ?? 'Étudiant').toString(),
                            style: const TextStyle(color: Colors.white, fontSize: 12.5, fontWeight: FontWeight.w800),
                          ),
                          Text(
                            '${v['matricule'] ?? ''} • ${v['ticketNumber'] ?? ''}',
                            style: const TextStyle(color: Color(0xFF94A3B8), fontSize: 11),
                          ),
                        ],
                      ),
                    ),
                    const Icon(Icons.check_circle_rounded, color: Color(0xFF34D399), size: 18),
                  ],
                ),
              ),
          ],
        ],
      ),
    );
  }

  Widget _buildLedgerAndMenuTab() {
    final c = context.pColors;
    final ledger = _ledger;
    final dishes = widget.canteenService.dishes;
    final sold = ledger?.totalTicketsSold ?? 0;
    final validated = ledger?.mealsValidated ?? 0;
    final pct = sold > 0 ? math.min(100, ((validated / sold) * 100).round()) : 0;

    return RefreshIndicator(
      onRefresh: () async {
        await _loadLedger();
        await widget.canteenService.fetchDishes();
      },
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Tableau de Bord des Ventes',
                      style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: c.fg),
                    ),
                    Text(
                      ledger?.formattedDate.isNotEmpty == true
                          ? ledger!.formattedDate
                          : 'Service en cours',
                      style: TextStyle(fontSize: 12, color: c.fgSecondary),
                    ),
                  ],
                ),
              ),
              OutlinedButton.icon(
                onPressed: _openArchivesSheet,
                icon: const Icon(Icons.history_rounded, size: 17),
                label: const Text('Archives'),
              ),
              const SizedBox(width: 8),
              OutlinedButton.icon(
                onPressed: _archivingLedger ? null : _archiveToday,
                icon: const Icon(Icons.archive_outlined, size: 17),
                label: Text(_archivingLedger ? '...' : 'Clôturer'),
              ),
            ],
          ),
          const SizedBox(height: 14),
          if (_loadingLedger && ledger == null)
            const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator()))
          else ...[
            GridView.count(
              crossAxisCount: 2,
              crossAxisSpacing: 10,
              mainAxisSpacing: 10,
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              childAspectRatio: 1.48,
              children: [
                _KpiCard(
                  label: 'TOTAL TICKETS VENDUS',
                  value: '$sold',
                  subLabel: 'Tarif subventionné 200 FCFA',
                  color: c.fg,
                ),
                _KpiCard(
                  label: 'REPAS SERVIS (VALIDÉS)',
                  value: '$validated',
                  subLabel: 'Passages au self',
                  color: AppTheme.success,
                ),
                _KpiCard(
                  label: 'TICKETS EN CIRCULATION',
                  value: '${ledger?.ticketsInCirculation ?? 0}',
                  subLabel: 'Disponibles',
                  color: AppTheme.primary,
                ),
                _KpiCard(
                  label: 'RECETTES ENCAISSÉES',
                  value: '${_formatFcfa(ledger?.revenueCollected ?? 0)} F',
                  subLabel: 'Compte Régie CROU-K',
                  color: c.fg,
                ),
              ],
            ),
            if (sold > 0) ...[
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: c.surface,
                  borderRadius: BorderRadius.circular(16),
                  border: Border.all(color: c.border),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(
                          'Progression du service du jour',
                          style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: c.fgSecondary),
                        ),
                        Text(
                          '$pct% scannés ($validated / $sold)',
                          style: TextStyle(fontSize: 12, fontWeight: FontWeight.w800, color: c.fg),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(8),
                      child: LinearProgressIndicator(
                        value: sold > 0 ? math.min(1.0, validated / sold) : 0,
                        minHeight: 8,
                        backgroundColor: c.border,
                        valueColor: const AlwaysStoppedAnimation<Color>(AppTheme.primary),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ],
          const SizedBox(height: 22),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                'Menu officiel du Resto U',
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800, color: c.fg),
              ),
              ElevatedButton.icon(
                onPressed: () => _openDishEditor(),
                icon: const Icon(Icons.add, size: 18),
                label: const Text('Ajouter'),
              ),
            ],
          ),
          const SizedBox(height: 10),
          if (dishes.isEmpty)
            Container(
              padding: const EdgeInsets.all(20),
              decoration: BoxDecoration(
                color: c.surface,
                borderRadius: BorderRadius.circular(18),
                border: Border.all(color: c.border),
              ),
              child: Text('Aucun plat enregistré pour le moment.', style: TextStyle(color: c.fgSecondary)),
            )
          else
            ...dishes.map(
              (dish) => Container(
                margin: const EdgeInsets.only(bottom: 10),
                decoration: BoxDecoration(
                  color: c.surface,
                  borderRadius: BorderRadius.circular(18),
                  border: Border.all(color: c.border),
                ),
                child: ListTile(
                  leading: ClipRRect(
                    borderRadius: BorderRadius.circular(10),
                    child: dish.imageUrl.isNotEmpty
                        ? Image.network(
                            dish.imageUrl,
                            width: 46,
                            height: 46,
                            fit: BoxFit.cover,
                            errorBuilder: (_, __, ___) => Container(
                              width: 46,
                              height: 46,
                              color: c.bg,
                              child: const Icon(Icons.restaurant, color: AppTheme.primary, size: 20),
                            ),
                          )
                        : Container(
                            width: 46,
                            height: 46,
                            color: c.bg,
                            child: const Icon(Icons.restaurant, color: AppTheme.primary, size: 20),
                          ),
                  ),
                  title: Text(
                    dish.name,
                    style: TextStyle(fontWeight: FontWeight.w800, color: c.fg, fontSize: 14),
                  ),
                  subtitle: Text(
                    '${dish.mealType == 'diner' ? 'Dîner (Soir)' : 'Déjeuner (Midi)'} • ${dish.isAvailable ? 'Disponible' : 'Épuisé'}',
                    style: TextStyle(
                      color: dish.isAvailable ? AppTheme.success : AppTheme.danger,
                      fontWeight: FontWeight.w700,
                      fontSize: 12,
                    ),
                  ),
                  trailing: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      IconButton(
                        onPressed: () => _openDishEditor(dish),
                        icon: Icon(Icons.edit_outlined, color: c.fg),
                      ),
                      IconButton(
                        onPressed: () async {
                          final res = await widget.canteenService.deleteDishAdmin(dish.id);
                          if (mounted && res['success'] == true) {
                            ScaffoldMessenger.of(context).showSnackBar(
                              const SnackBar(content: Text('Plat retiré du menu.')),
                            );
                          }
                        },
                        icon: const Icon(Icons.delete_outline, color: AppTheme.danger),
                      ),
                    ],
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildStudentsTab() {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.all(16),
          child: TextField(
            controller: _studentSearchCtrl,
            onChanged: (val) {
              _searchDebounce?.cancel();
              _searchDebounce = Timer(
                const Duration(milliseconds: 350),
                () => _loadStudents(val),
              );
            },
            decoration: InputDecoration(
              labelText: 'Rechercher un étudiant (nom, matricule, e-mail)',
              prefixIcon: const Icon(Icons.search),
              suffixIcon: _studentSearchCtrl.text.isNotEmpty
                  ? IconButton(
                      onPressed: () {
                        _studentSearchCtrl.clear();
                        _loadStudents('');
                      },
                      icon: const Icon(Icons.clear),
                    )
                  : null,
            ),
          ),
        ),
        Expanded(
          child: RefreshIndicator(
            onRefresh: _loadStudents,
            child: _loadingStudents && _students.isEmpty
                ? const Center(child: CircularProgressIndicator())
                : ListView.builder(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    itemCount: _students.length,
                    itemBuilder: (ctx, i) {
                      final st = _students[i];
                      return Card(
                        margin: const EdgeInsets.only(bottom: 12),
                        child: Padding(
                          padding: const EdgeInsets.all(14),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                          st.displayName,
                                          style: const TextStyle(
                                            fontWeight: FontWeight.w800,
                                            fontSize: 15,
                                          ),
                                        ),
                                        const SizedBox(height: 2),
                                        Text(
                                          '${st.matricule} • ${st.campus}',
                                          style: const TextStyle(
                                            fontSize: 12,
                                            color: AppTheme.textSecondaryLight,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                  Container(
                                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                                    decoration: BoxDecoration(
                                      color: st.isBlocked
                                          ? AppTheme.danger.withValues(alpha: 0.12)
                                          : AppTheme.success.withValues(alpha: 0.12),
                                      borderRadius: BorderRadius.circular(10),
                                    ),
                                    child: Text(
                                      st.isBlocked
                                          ? 'BLOQUÉ'
                                          : '${st.validTicketsCount} actif(s)',
                                      style: TextStyle(
                                        fontSize: 11,
                                        fontWeight: FontWeight.w800,
                                        color: st.isBlocked ? AppTheme.danger : AppTheme.secondaryGreen,
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                              const SizedBox(height: 12),
                              Wrap(
                                spacing: 8,
                                runSpacing: 8,
                                children: [
                                  OutlinedButton.icon(
                                    onPressed: () => _grantTicketsDialog(st),
                                    icon: const Icon(Icons.confirmation_number_outlined, size: 16),
                                    label: const Text('+ Tickets'),
                                  ),
                                  OutlinedButton.icon(
                                    onPressed: () => _unblockOrResetPin(st),
                                    icon: const Icon(Icons.pin_outlined, size: 16),
                                    label: Text(st.isBlocked ? 'Débloquer' : 'Réinit. PIN'),
                                  ),
                                  OutlinedButton.icon(
                                    onPressed: () => _resetStudentPasswordDialog(st),
                                    icon: const Icon(Icons.key_outlined, size: 16),
                                    label: const Text('MDP'),
                                  ),
                                  OutlinedButton.icon(
                                    style: OutlinedButton.styleFrom(
                                      foregroundColor: AppTheme.danger,
                                    ),
                                    onPressed: () => _deleteStudent(st),
                                    icon: const Icon(Icons.delete_outline, size: 16),
                                    label: const Text('Supprimer'),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      );
                    },
                  ),
          ),
        ),
      ],
    );
  }

  Widget _buildFraudLogsTab() {
    return RefreshIndicator(
      onRefresh: _loadFrauds,
      child: _loadingFrauds && _fraudLogs.isEmpty
          ? const Center(child: CircularProgressIndicator())
          : _fraudLogs.isEmpty
              ? ListView(
                  children: const [
                    SizedBox(height: 120),
                    Center(
                      child: Column(
                        children: [
                          Icon(Icons.verified_user, size: 48, color: AppTheme.success),
                          SizedBox(height: 12),
                          Text(
                            'Aucune anomalie ou fraude détectée.',
                            style: TextStyle(fontWeight: FontWeight.w700),
                          ),
                        ],
                      ),
                    ),
                  ],
                )
              : ListView.builder(
                  padding: const EdgeInsets.all(16),
                  itemCount: _fraudLogs.length,
                  itemBuilder: (ctx, i) {
                    final log = _fraudLogs[i];
                    final isCrit = log.severity == 'critical';
                    return Card(
                      margin: const EdgeInsets.only(bottom: 10),
                      child: Padding(
                        padding: const EdgeInsets.all(14),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Icon(
                                  Icons.warning_amber_rounded,
                                  color: isCrit ? AppTheme.danger : AppTheme.warning,
                                ),
                                const SizedBox(width: 8),
                                Expanded(
                                  child: Text(
                                    '${log.studentName} (${log.matricule})',
                                    style: const TextStyle(fontWeight: FontWeight.w800),
                                  ),
                                ),
                                Text(
                                  log.timestamp,
                                  style: const TextStyle(
                                    fontSize: 11,
                                    color: AppTheme.textSecondaryLight,
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 6),
                            Text(
                              log.reason,
                              style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                            ),
                            if (log.ticketNumber.isNotEmpty) ...[
                              const SizedBox(height: 4),
                              Text(
                                'Ticket : ${log.ticketNumber}',
                                style: const TextStyle(
                                  fontSize: 11,
                                  fontFamily: 'monospace',
                                  color: AppTheme.textSecondaryLight,
                                ),
                              ),
                            ],
                          ],
                        ),
                      ),
                    );
                  },
                ),
    );
  }

  Future<void> _loadPushStats({bool force = false}) async {
    if (!mounted) return;
    setState(() {
      _loadingPushStats = true;
      _pushError = null;
    });
    try {
      final stats = await widget.pushService.fetchPushAdminStats(force: force);
      if (!mounted) return;
      setState(() {
        _pushStats = stats;
        _loadingPushStats = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loadingPushStats = false;
        _pushError = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  Future<void> _toggleAutoDailyPush() async {
    final stats = _pushStats;
    if (stats == null || _updatingAutoDaily) return;
    final nextVal = !stats.autoDailyEnabled;
    setState(() {
      _updatingAutoDaily = true;
      _pushError = null;
    });
    try {
      await widget.pushService.updateAutoDailyConfig(nextVal);
      if (!mounted) return;
      setState(() {
        _updatingAutoDaily = false;
        _pushStats = PushAdminStats(
          activeDevices: stats.activeDevices,
          iosCount: stats.iosCount,
          androidCount: stats.androidCount,
          fcmAndroidCount: stats.fcmAndroidCount,
          desktopCount: stats.desktopCount,
          autoDailyEnabled: nextVal,
          warning: stats.warning,
          templates: stats.templates,
        );
      });
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            nextVal
                ? 'Rappel automatique 10h30 activé.'
                : 'Rappel automatique mis en pause.',
          ),
          backgroundColor: AppTheme.success,
        ),
      );
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _updatingAutoDaily = false;
        _pushError = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  Future<void> _sendPushBroadcast() async {
    final title = _pushTitleCtrl.text.trim();
    final body = _pushBodyCtrl.text.trim();
    if (title.isEmpty || body.isEmpty) {
      setState(() => _pushError = 'Renseignez un titre et un message.');
      return;
    }
    FocusScope.of(context).unfocus();
    HapticFeedback.mediumImpact();
    setState(() {
      _sendingPushBroadcast = true;
      _pushError = null;
      _pushBroadcastResult = null;
    });
    try {
      final result = await widget.pushService.broadcastPush(
        title: title,
        body: body,
        url: _pushTargetUrl,
      );
      if (!mounted) return;
      setState(() {
        _sendingPushBroadcast = false;
        _pushBroadcastResult = result;
      });
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'Notification envoyée à ${result.sentCount} appareil(s) !',
          ),
          backgroundColor: AppTheme.success,
        ),
      );
      unawaited(_loadPushStats(force: true));
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _sendingPushBroadcast = false;
        _pushError = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  Widget _buildPushStudioTab() {
    final c = context.pColors;
    final stats = _pushStats;
    final templates = stats?.templates ?? BadingTemplate.defaults;

    return RefreshIndicator(
      onRefresh: () => _loadPushStats(force: true),
      child: ListView(
        physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 36),
        children: [
          Container(
            padding: const EdgeInsets.all(18),
            decoration: BoxDecoration(
              color: c.surface,
              borderRadius: BorderRadius.circular(24),
              border: Border.all(color: c.border),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Container(
                      width: 44,
                      height: 44,
                      decoration: BoxDecoration(
                        color: AppTheme.primary.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(14),
                      ),
                      child: const Icon(
                        Icons.notifications_active_rounded,
                        color: AppTheme.primary,
                        size: 22,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Studio Notifications Push · FCM V1',
                            style: TextStyle(
                              fontSize: 16.5,
                              fontWeight: FontWeight.w900,
                              color: c.fg,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            'Envoyer des alertes motivantes à tous les étudiants abonnés',
                            style: TextStyle(
                              fontSize: 12.5,
                              color: c.fgSecondary,
                              fontWeight: FontWeight.w500,
                            ),
                          ),
                        ],
                      ),
                    ),
                    SizedBox(
                      height: 44,
                      child: OutlinedButton.icon(
                        onPressed: _loadingPushStats
                            ? null
                            : () => unawaited(_loadPushStats(force: true)),
                        style: OutlinedButton.styleFrom(
                          side: BorderSide(color: c.border),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                          padding: const EdgeInsets.symmetric(horizontal: 12),
                        ),
                        icon: _loadingPushStats
                            ? const SizedBox(
                                width: 15,
                                height: 15,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: AppTheme.primary,
                                ),
                              )
                            : Icon(Icons.refresh_rounded, size: 17, color: c.fg),
                        label: Text(
                          'Actualiser',
                          style: TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.w700,
                            color: c.fg,
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 16),

                // 4 KPI Cards (2x2 grid)
                GridView.count(
                  crossAxisCount: 2,
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  mainAxisSpacing: 10,
                  crossAxisSpacing: 10,
                  childAspectRatio: 1.55,
                  children: [
                    _KpiCard(
                      label: 'APPAREILS ABONNÉS',
                      value: stats != null ? '${stats.activeDevices}' : '—',
                      subLabel: 'FCM V1 + Web Push',
                      color: AppTheme.primary,
                    ),
                    _KpiCard(
                      label: 'IPHONE PWA',
                      value: stats != null ? '${stats.iosCount}' : '—',
                      subLabel: 'Web Push iOS',
                      color: c.fg,
                    ),
                    _KpiCard(
                      label: 'ANDROID',
                      value: stats != null ? '${stats.androidCount}' : '—',
                      subLabel: stats != null && stats.fcmAndroidCount > 0
                          ? '${stats.fcmAndroidCount} natif FCM V1'
                          : 'App + Chrome Android',
                      color: AppTheme.success,
                    ),
                    Container(
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(
                        color: c.bg,
                        borderRadius: BorderRadius.circular(20),
                        border: Border.all(color: c.border),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Text(
                            'RAPPEL AUTO 10H30',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 10.5,
                              color: c.fgSecondary,
                              fontWeight: FontWeight.w800,
                              letterSpacing: 0.4,
                            ),
                          ),
                          SizedBox(
                            height: 36,
                            child: FilledButton(
                              onPressed: stats == null || _updatingAutoDaily
                                  ? null
                                  : _toggleAutoDailyPush,
                              style: FilledButton.styleFrom(
                                backgroundColor: (stats?.autoDailyEnabled ?? false)
                                    ? AppTheme.success.withValues(alpha: 0.16)
                                    : c.grouped,
                                foregroundColor: (stats?.autoDailyEnabled ?? false)
                                    ? AppTheme.success
                                    : c.fgSecondary,
                                elevation: 0,
                                padding: const EdgeInsets.symmetric(horizontal: 12),
                                shape: RoundedRectangleBorder(
                                  borderRadius: BorderRadius.circular(20),
                                ),
                              ),
                              child: Text(
                                _updatingAutoDaily
                                    ? 'Mise à jour...'
                                    : (stats?.autoDailyEnabled ?? false)
                                        ? 'Actif (Lun–Sam)'
                                        : 'En pause',
                                style: const TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w900,
                                ),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),

                if (stats?.warning != null && stats!.warning!.isNotEmpty) ...[
                  const SizedBox(height: 12),
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: AppTheme.warning.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(14),
                      border: Border.all(
                        color: AppTheme.warning.withValues(alpha: 0.35),
                      ),
                    ),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Icon(
                          Icons.warning_amber_rounded,
                          color: AppTheme.warning,
                          size: 18,
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            stats.warning!,
                            style: TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w600,
                              color: c.fg,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],

                if (_pushError != null) ...[
                  const SizedBox(height: 12),
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: AppTheme.danger.withValues(alpha: 0.08),
                      borderRadius: BorderRadius.circular(14),
                      border: Border.all(
                        color: AppTheme.danger.withValues(alpha: 0.3),
                      ),
                    ),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Icon(
                          Icons.error_outline_rounded,
                          color: AppTheme.danger,
                          size: 18,
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            _pushError!,
                            style: const TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w700,
                              color: AppTheme.danger,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],

                if (_pushBroadcastResult != null) ...[
                  const SizedBox(height: 12),
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: AppTheme.success.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(14),
                      border: Border.all(
                        color: AppTheme.success.withValues(alpha: 0.35),
                      ),
                    ),
                    child: Row(
                      children: [
                        const Icon(
                          Icons.check_circle_rounded,
                          color: AppTheme.success,
                          size: 18,
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            'Campagne envoyée : ${_pushBroadcastResult!.sentCount} reçue(s) sur ${_pushBroadcastResult!.totalDevices} appareil(s) (${_pushBroadcastResult!.fcmSentCount} FCM V1).',
                            style: const TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w800,
                              color: AppTheme.success,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],

                const SizedBox(height: 18),
                Row(
                  children: [
                    const Icon(Icons.notifications_rounded, color: AppTheme.primary, size: 17),
                    const SizedBox(width: 6),
                    Text(
                      'MODÈLES « TON BADING » PRÊTS À ENVOYER',
                      style: TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.w900,
                        letterSpacing: 0.4,
                        color: c.fgSecondary,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                ...templates.map(
                  (tpl) => Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: Material(
                      color: c.bg,
                      borderRadius: BorderRadius.circular(16),
                      child: InkWell(
                        borderRadius: BorderRadius.circular(16),
                        onTap: () {
                          HapticFeedback.selectionClick();
                          setState(() {
                            _pushTitleCtrl.text = tpl.title;
                            _pushBodyCtrl.text = tpl.body;
                            _pushTargetUrl = tpl.url;
                          });
                        },
                        child: Container(
                          width: double.infinity,
                          padding: const EdgeInsets.all(13),
                          decoration: BoxDecoration(
                            borderRadius: BorderRadius.circular(16),
                            border: Border.all(color: c.border),
                          ),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                tpl.label.toUpperCase(),
                                style: const TextStyle(
                                  fontSize: 10.5,
                                  fontWeight: FontWeight.w900,
                                  color: AppTheme.primary,
                                  letterSpacing: 0.4,
                                ),
                              ),
                              const SizedBox(height: 3),
                              Text(
                                tpl.title,
                                style: TextStyle(
                                  fontSize: 13.5,
                                  fontWeight: FontWeight.w800,
                                  color: c.fg,
                                ),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                tpl.body,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 12,
                                  color: c.fgSecondary,
                                  height: 1.35,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                ),

                const SizedBox(height: 14),
                Text(
                  'Titre de la notification',
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w800,
                    color: c.fg,
                  ),
                ),
                const SizedBox(height: 6),
                TextField(
                  controller: _pushTitleCtrl,
                  maxLength: 120,
                  style: TextStyle(
                    fontSize: 14.5,
                    fontWeight: FontWeight.w700,
                    color: c.fg,
                  ),
                  decoration: InputDecoration(
                    hintText: 'Ex: Yako le rang, viens prendre ton ticket ! 🔥',
                    filled: true,
                    fillColor: c.bg,
                    counterText: '',
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                      borderSide: BorderSide(color: c.border),
                    ),
                    enabledBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                      borderSide: BorderSide(color: c.border),
                    ),
                    focusedBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                      borderSide: const BorderSide(color: AppTheme.primary, width: 1.6),
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                Text(
                  'Message motivant (ton bading)',
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w800,
                    color: c.fg,
                  ),
                ),
                const SizedBox(height: 6),
                TextField(
                  controller: _pushBodyCtrl,
                  maxLines: 3,
                  maxLength: 320,
                  style: TextStyle(
                    fontSize: 14,
                    color: c.fg,
                    height: 1.4,
                  ),
                  decoration: InputDecoration(
                    hintText: 'Écris ton message pour motiver les étudiants...',
                    filled: true,
                    fillColor: c.bg,
                    counterText: '',
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                      borderSide: BorderSide(color: c.border),
                    ),
                    enabledBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                      borderSide: BorderSide(color: c.border),
                    ),
                    focusedBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                      borderSide: const BorderSide(color: AppTheme.primary, width: 1.6),
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                Text(
                  'Ouverture au clic',
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w800,
                    color: c.fg,
                  ),
                ),
                const SizedBox(height: 6),
                DropdownButtonFormField<String>(
                  value: _pushTargetUrl,
                  dropdownColor: c.surface,
                  style: TextStyle(
                    fontSize: 13.5,
                    fontWeight: FontWeight.w700,
                    color: c.fg,
                  ),
                  decoration: InputDecoration(
                    filled: true,
                    fillColor: c.bg,
                    contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                      borderSide: BorderSide(color: c.border),
                    ),
                    enabledBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                      borderSide: BorderSide(color: c.border),
                    ),
                  ),
                  items: const [
                    DropdownMenuItem(value: '/', child: Text('Accueil / Achat ticket')),
                    DropdownMenuItem(value: '/#radar', child: Text('Radar File 65 m')),
                    DropdownMenuItem(value: '/#tickets', child: Text('Mes Tickets')),
                  ],
                  onChanged: (val) {
                    if (val != null) setState(() => _pushTargetUrl = val);
                  },
                ),
                const SizedBox(height: 16),
                SizedBox(
                  height: 50,
                  child: FilledButton.icon(
                    onPressed: _sendingPushBroadcast ? null : _sendPushBroadcast,
                    style: FilledButton.styleFrom(
                      backgroundColor: AppTheme.primary,
                      foregroundColor: Colors.white,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(16),
                      ),
                    ),
                    icon: _sendingPushBroadcast
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(
                              strokeWidth: 2.2,
                              color: Colors.white,
                            ),
                          )
                        : const Icon(Icons.send_rounded, size: 19),
                    label: Text(
                      _sendingPushBroadcast
                          ? 'Envoi FCM V1 en cours...'
                          : 'Envoyer la notification à tous',
                      style: const TextStyle(
                        fontSize: 14.5,
                        fontWeight: FontWeight.w900,
                      ),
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

class _TurnstileModePill extends StatelessWidget {
  final IconData icon;
  final String label;
  final bool active;
  final VoidCallback onTap;

  const _TurnstileModePill({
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
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: Container(
          height: 40,
          decoration: BoxDecoration(
            color: active ? AppTheme.primary : Colors.transparent,
            borderRadius: BorderRadius.circular(12),
          ),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icon, size: 15, color: active ? Colors.white : c.fgSecondary),
              const SizedBox(width: 5),
              Flexible(
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 12,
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

class _KpiCard extends StatelessWidget {
  final String label;
  final String value;
  final String subLabel;
  final Color color;

  const _KpiCard({
    required this.label,
    required this.value,
    required this.subLabel,
    required this.color,
  });

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: c.surface,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: c.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontSize: 10.5,
              color: c.fgSecondary,
              fontWeight: FontWeight.w800,
              letterSpacing: 0.4,
            ),
          ),
          Text(
            value,
            style: TextStyle(
              fontSize: 24,
              fontWeight: FontWeight.w900,
              color: color,
            ),
          ),
          Text(
            subLabel,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontSize: 11,
              color: c.fgSecondary,
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ),
    );
  }
}
