import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:nfc_manager/nfc_manager.dart';
import '../models/models.dart';
import '../services/admin_live_sync.dart';
import '../services/auth_service.dart';
import '../services/canteen_service.dart';
import '../services/ticket_service.dart';
import '../theme/app_theme.dart';

class AdminScreen extends StatefulWidget {
  final AuthService authService;
  final TicketService ticketService;
  final CanteenService canteenService;

  const AdminScreen({
    super.key,
    required this.authService,
    required this.ticketService,
    required this.canteenService,
  });

  @override
  State<AdminScreen> createState() => _AdminScreenState();
}

class _AdminScreenState extends State<AdminScreen> with WidgetsBindingObserver {
  int _tabIndex = 0; // 0: Tourniquet, 1: Bilan & Plats, 2: Étudiants, 3: Fraude

  // Tourniquet (QR + NFC)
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
    _liveSync = AdminLiveSync(
      api: widget.ticketService.api,
      getAdminToken: () => widget.authService.adminToken,
      onLedgerChanged: _scheduleLiveLedgerRefresh,
      onFraudChanged: () => _loadFrauds(silent: true),
      onStudentsChanged: _scheduleLiveStudentsRefresh,
      onDishesChanged: () => unawaited(widget.canteenService.fetchDishes()),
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
      if (mounted) unawaited(_loadStudents(null, silent: true));
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _liveSync?.dispose();
    _liveLedgerDebounce?.cancel();
    _liveStudentsDebounce?.cancel();
    _searchDebounce?.cancel();
    _manualSerialCtrl.dispose();
    _studentSearchCtrl.dispose();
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

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppTheme.lightBackground,
      appBar: AppBar(
        backgroundColor: AppTheme.darkBackground,
        foregroundColor: Colors.white,
        iconTheme: const IconThemeData(color: Colors.white),
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Portail Contrôle CROU-K',
              style: TextStyle(color: Colors.white, fontSize: 16, fontWeight: FontWeight.w800),
            ),
            Text(
              widget.authService.currentUser?.displayName ?? 'Administration UPGC',
              style: const TextStyle(color: Color(0xFF94A3B8), fontSize: 11),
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
              widget.canteenService.refreshAll();
            },
            icon: const Icon(Icons.refresh, color: Colors.white),
          ),
          IconButton(
            tooltip: 'Déconnexion',
            onPressed: () => widget.authService.logout(),
            icon: const Icon(Icons.logout, color: Colors.white),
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
        ],
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tabIndex,
        onDestinationSelected: (idx) {
          setState(() => _tabIndex = idx);
          if (idx == 1) {
            unawaited(_loadLedger(silent: true));
          } else if (idx == 3) {
            unawaited(_loadFrauds(silent: true));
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
        ],
      ),
    );
  }

  Widget _buildTurnstileTab() {
    final result = _validationResult;
    final status = (result?['status'] ?? '').toString();
    final isSuccess = status == 'valid';
    final isDanger = status == 'used' || status == 'fraud_detected' || status == 'invalid';
    final coords = result?['studentCoordinates'] is Map
        ? Map<String, dynamic>.from(result!['studentCoordinates'])
        : null;

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Container(
          height: 280,
          decoration: BoxDecoration(
            color: Colors.black,
            borderRadius: BorderRadius.circular(20),
            border: Border.all(
              color: isSuccess
                  ? AppTheme.success
                  : isDanger
                      ? AppTheme.danger
                      : AppTheme.borderDark,
              width: 2.5,
            ),
          ),
          clipBehavior: Clip.antiAlias,
          child: Stack(
            children: [
              MobileScanner(
                controller: _scannerController,
                onDetect: _onQrDetected,
              ),
              Positioned(
                top: 12,
                left: 12,
                right: 12,
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                      decoration: BoxDecoration(
                        color: Colors.black.withValues(alpha: 0.65),
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: Row(
                        children: [
                          Icon(
                            _scannerPaused ? Icons.pause_circle : Icons.qr_code_scanner,
                            size: 16,
                            color: _scannerPaused ? AppTheme.warning : AppTheme.success,
                          ),
                          const SizedBox(width: 6),
                          Text(
                            _scannerPaused ? 'Caméra en pause' : 'Scan QR actif',
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: 12,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ],
                      ),
                    ),
                    Row(
                      children: [
                        IconButton.filled(
                          style: IconButton.styleFrom(
                            backgroundColor: Colors.black.withValues(alpha: 0.65),
                          ),
                          onPressed: () => _scannerController.toggleTorch(),
                          icon: const Icon(Icons.flashlight_on, color: Colors.white, size: 18),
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
        ),
        const SizedBox(height: 14),
        Row(
          children: [
            Expanded(
              child: ElevatedButton.icon(
                style: ElevatedButton.styleFrom(
                  backgroundColor: _nfcListening ? AppTheme.secondaryGreen : AppTheme.darkBackground,
                ),
                onPressed: _toggleNfcReader,
                icon: Icon(_nfcListening ? Icons.nfc : Icons.contactless),
                label: Text(_nfcListening ? 'Lecteur NFC actif...' : 'Activer lecteur NFC'),
              ),
            ),
          ],
        ),
        const SizedBox(height: 14),
        Row(
          children: [
            Expanded(
              child: TextField(
                controller: _manualSerialCtrl,
                textCapitalization: TextCapitalization.characters,
                decoration: const InputDecoration(
                  labelText: 'Saisie manuelle (Ticket CROUK ou Matricule)',
                  hintText: 'CROUK-2026-123456',
                ),
              ),
            ),
            const SizedBox(width: 10),
            SizedBox(
              height: 52,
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
        if (result != null) ...[
          const SizedBox(height: 16),
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: isSuccess
                  ? const Color(0xFFECFDF5)
                  : const Color(0xFFFEF2F2),
              borderRadius: BorderRadius.circular(16),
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
                      size: 26,
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        isSuccess ? 'PASSAGE ACCORDÉ' : 'PASSAGE REFUSÉ ($status)',
                        style: TextStyle(
                          fontSize: 15,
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
                const SizedBox(height: 8),
                Text(
                  (result['message'] ?? '').toString(),
                  style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                ),
                if (coords != null) ...[
                  const Divider(height: 20),
                  Row(
                    children: [
                      CircleAvatar(
                        radius: 22,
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
                              style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14),
                            ),
                            Text(
                              '${coords['matricule'] ?? ''} • ${coords['campus'] ?? 'UPGC'}',
                              style: const TextStyle(
                                fontSize: 12,
                                color: AppTheme.textSecondaryLight,
                              ),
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

  Widget _buildLedgerAndMenuTab() {
    final ledger = _ledger;
    final dishes = widget.canteenService.dishes;

    return RefreshIndicator(
      onRefresh: () async {
        await _loadLedger();
        await widget.canteenService.fetchDishes();
      },
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'Bilan Journalier CROU-K',
                      style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
                    ),
                    Text(
                      ledger?.formattedDate.isNotEmpty == true
                          ? ledger!.formattedDate
                          : 'Service en cours',
                      style: const TextStyle(fontSize: 12, color: AppTheme.textSecondaryLight),
                    ),
                  ],
                ),
              ),
              OutlinedButton.icon(
                onPressed: _archivingLedger ? null : _archiveToday,
                icon: const Icon(Icons.archive_outlined, size: 18),
                label: Text(_archivingLedger ? '...' : 'Clôturer'),
              ),
            ],
          ),
          const SizedBox(height: 12),
          if (_loadingLedger && ledger == null)
            const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator()))
          else
            GridView.count(
              crossAxisCount: 2,
              crossAxisSpacing: 10,
              mainAxisSpacing: 10,
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              childAspectRatio: 1.55,
              children: [
                _KpiCard(
                  label: 'Tickets vendus',
                  value: '${ledger?.totalTicketsSold ?? 0}',
                  color: AppTheme.primary,
                ),
                _KpiCard(
                  label: 'Repas validés',
                  value: '${ledger?.mealsValidated ?? 0}',
                  color: AppTheme.success,
                ),
                _KpiCard(
                  label: 'En circulation',
                  value: '${ledger?.ticketsInCirculation ?? 0}',
                  color: AppTheme.warning,
                ),
                _KpiCard(
                  label: 'Recette du jour',
                  value: '${ledger?.revenueCollected ?? 0} F',
                  color: AppTheme.darkBackground,
                ),
              ],
            ),
          const SizedBox(height: 24),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              const Text(
                'Menu officiel du Resto U',
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800),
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
            const Card(
              child: Padding(
                padding: EdgeInsets.all(20),
                child: Text('Aucun plat enregistré pour le moment.'),
              ),
            )
          else
            ...dishes.map(
              (dish) => Card(
                margin: const EdgeInsets.only(bottom: 10),
                child: ListTile(
                  title: Text(
                    dish.name,
                    style: const TextStyle(fontWeight: FontWeight.w700),
                  ),
                  subtitle: Text(
                    '${dish.mealType == 'diner' ? 'Dîner (Soir)' : 'Déjeuner (Midi)'} • ${dish.isAvailable ? 'Disponible' : 'Épuisé'}',
                    style: TextStyle(
                      color: dish.isAvailable ? AppTheme.secondaryGreen : AppTheme.danger,
                      fontWeight: FontWeight.w600,
                      fontSize: 12,
                    ),
                  ),
                  trailing: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      IconButton(
                        onPressed: () => _openDishEditor(dish),
                        icon: const Icon(Icons.edit_outlined),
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
}

class _KpiCard extends StatelessWidget {
  final String label;
  final String value;
  final Color color;

  const _KpiCard({
    required this.label,
    required this.value,
    required this.color,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppTheme.borderLight),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Text(
            label,
            style: const TextStyle(
              fontSize: 12,
              color: AppTheme.textSecondaryLight,
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            value,
            style: TextStyle(
              fontSize: 22,
              fontWeight: FontWeight.w900,
              color: color,
            ),
          ),
        ],
      ),
    );
  }
}
