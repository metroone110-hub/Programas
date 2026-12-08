import 'dart:async';
import 'dart:convert';
import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import '../services/auth_service.dart';
import '../services/canteen_service.dart';
import '../services/push_service.dart';
import '../services/ticket_service.dart';
import '../theme/app_theme.dart';
import '../widgets/crouk_gallery_about.dart';
import '../widgets/dish_widgets.dart';
import '../widgets/ios_motion_kit.dart';
import '../widgets/live_weather_sky.dart';
import '../widgets/mystery_dish_game_card.dart';
import '../widgets/notifications_sheet.dart';
import '../widgets/programas_bottom_nav.dart';
import '../widgets/programas_navbar.dart';
import '../widgets/radar_widgets.dart';
import '../widgets/student_avatar.dart';
import '../widgets/ticket_counter_box.dart';
import '../widgets/ticket_widgets.dart';
import 'pin_screen.dart';
import 'support_screen.dart';
import 'package:url_launcher/url_launcher.dart';
import 'tickets_screen.dart';

/// Exact 5-tab Programas UI Shell (`Accueil`, `Menu`, `Radar`, `Tickets`, `Profil`)
class HomeScreen extends StatefulWidget {
  final AuthService authService;
  final TicketService ticketService;
  final CanteenService canteenService;
  final PushService pushService;
  final ThemeController themeController;
  final VoidCallback onLockNow;

  const HomeScreen({
    super.key,
    required this.authService,
    required this.ticketService,
    required this.canteenService,
    required this.pushService,
    required this.themeController,
    required this.onLockNow,
  });

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  int _tabIndex = 0; // 0 = Accueil, 1 = Menu, 2 = Radar, 3 = Tickets, 4 = Profil
  String _selectedMealType = 'dejeuner';
  String _selectedCategory = 'all';
  String _menuSearchQuery = '';
  final TextEditingController _menuSearchCtrl = TextEditingController();
  final ValueNotifier<double> _scrollProgress = ValueNotifier<double>(0.0);

  // Profile editor state
  bool _editingProfile = false;
  bool _savingProfile = false;
  bool _uploadingPhoto = false;
  late TextEditingController _nameCtrl;
  late TextEditingController _phoneCtrl;
  late TextEditingController _campusCtrl;

  @override
  void initState() {
    super.initState();
    final hour = DateTime.now().hour;
    if (hour >= 15) {
      _selectedMealType = 'diner';
    }
    final user = widget.authService.currentUser;
    _nameCtrl = TextEditingController(text: user?.displayName ?? '');
    _phoneCtrl = TextEditingController(text: user?.phone ?? '');
    _campusCtrl = TextEditingController(text: user?.campus ?? 'Campus UPGC Korhogo');
    widget.pushService.onNavigateUrl = _handleNotificationUrl;
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _phoneCtrl.dispose();
    if (widget.pushService.onNavigateUrl == _handleNotificationUrl) {
      widget.pushService.onNavigateUrl = null;
    }
    _campusCtrl.dispose();
    _menuSearchCtrl.dispose();
    _scrollProgress.dispose();
    super.dispose();
  }

  void _openCart() {
    showCartDrawerModal(
      context: context,
      canteenService: widget.canteenService,
      ticketService: widget.ticketService,
      onOpenTransfer: () => showTransferTicketDialog(
        context: context,
        ticketService: widget.ticketService,
      ),
      onPurchased: () => setState(() => _tabIndex = 3),
    );
  }

  void _openSupport() {
    Navigator.push(
      context,
      MaterialPageRoute(
        builder: (_) => SupportScreen(
          ticketService: widget.ticketService,
          dishes: widget.canteenService.dishes,
        ),
      ),
    );
  }

  void _openPinSetup() {
    Navigator.push(
      context,
      MaterialPageRoute(
        builder: (ctx) => PinScreen(
          authService: widget.authService,
          isSetupMode: true,
          onUnlocked: () {
            Navigator.pop(ctx);
            ScaffoldMessenger.of(context).showSnackBar(
              const SnackBar(
                content: Text('Code PIN enregistré sur votre compte CROU.'),
                backgroundColor: AppTheme.success,
              ),
            );
          },
        ),
      ),
    );
  }


  Future<void> _pickAndUploadProfilePhoto(ImageSource source) async {
    final user = widget.authService.currentUser;
    if (user == null || _uploadingPhoto) return;
    try {
      final picker = ImagePicker();
      final picked = await picker.pickImage(
        source: source,
        maxWidth: 320,
        maxHeight: 320,
        imageQuality: 72,
      );
      if (picked == null) return;

      setState(() => _uploadingPhoto = true);
      final bytes = await picked.readAsBytes();
      String mime = 'image/jpeg';
      if (bytes.length >= 4 &&
          bytes[0] == 0x89 &&
          bytes[1] == 0x50 &&
          bytes[2] == 0x4E &&
          bytes[3] == 0x47) {
        mime = 'image/png';
      } else if (bytes.length >= 12 &&
          bytes[0] == 0x52 &&
          bytes[1] == 0x49 &&
          bytes[2] == 0x46 &&
          bytes[3] == 0x46 &&
          bytes[8] == 0x57 &&
          bytes[9] == 0x45 &&
          bytes[10] == 0x42 &&
          bytes[11] == 0x50) {
        mime = 'image/webp';
      }
      final dataUri = 'data:$mime;base64,${base64Encode(bytes)}';
      if (dataUri.length > 118000) {
        if (!mounted) return;
        setState(() => _uploadingPhoto = false);
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Photo trop volumineuse (max 120 Ko). Essayez une image JPEG ou appareil photo.'),
            backgroundColor: AppTheme.danger,
          ),
        );
        return;
      }

      final res = await widget.authService.updateProfile(
        displayName: user.displayName,
        phone: user.phone ?? '',
        campus: user.campus ?? 'Campus UPGC Korhogo',
        photoURL: dataUri,
      );
      if (!mounted) return;
      setState(() => _uploadingPhoto = false);
      HapticFeedback.lightImpact();
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            res['success'] == true
                ? 'Photo de profil mise à jour !'
                : (res['message'] ?? "Impossible d'enregistrer la photo.").toString(),
          ),
          backgroundColor: res['success'] == true ? AppTheme.success : AppTheme.danger,
        ),
      );
    } catch (_) {
      if (!mounted) return;
      setState(() => _uploadingPhoto = false);
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text("Impossible d'ouvrir la photo."),
          backgroundColor: AppTheme.danger,
        ),
      );
    }
  }

  Future<void> _removeProfilePhoto() async {
    final user = widget.authService.currentUser;
    if (user == null || _uploadingPhoto || (user.photoURL ?? '').isEmpty) return;
    setState(() => _uploadingPhoto = true);
    final res = await widget.authService.updateProfile(
      displayName: user.displayName,
      phone: user.phone ?? '',
      campus: user.campus ?? 'Campus UPGC Korhogo',
      photoURL: '',
    );
    if (!mounted) return;
    setState(() => _uploadingPhoto = false);
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          res['success'] == true
              ? 'Photo de profil supprimée.'
              : (res['message'] ?? 'Suppression impossible.').toString(),
        ),
        backgroundColor: res['success'] == true ? AppTheme.success : AppTheme.danger,
      ),
    );
  }

  void _showPhotoOptionsSheet() {
    if (_uploadingPhoto) return;
    HapticFeedback.lightImpact();
    final c = context.pColors;
    final hasPhoto = (widget.authService.currentUser?.photoURL ?? '').trim().isNotEmpty;
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: c.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
      ),
      builder: (ctx) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                'Photo de profil étudiant',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800, color: c.fg),
              ),
              const SizedBox(height: 16),
              SizedBox(
                height: 48,
                child: FilledButton.icon(
                  style: FilledButton.styleFrom(backgroundColor: AppTheme.primary),
                  onPressed: () {
                    Navigator.pop(ctx);
                    unawaited(_pickAndUploadProfilePhoto(ImageSource.gallery));
                  },
                  icon: const Icon(Icons.photo_library_outlined),
                  label: const Text('Choisir depuis la galerie'),
                ),
              ),
              const SizedBox(height: 10),
              SizedBox(
                height: 48,
                child: OutlinedButton.icon(
                  onPressed: () {
                    Navigator.pop(ctx);
                    unawaited(_pickAndUploadProfilePhoto(ImageSource.camera));
                  },
                  icon: Icon(Icons.camera_alt_outlined, color: c.fg),
                  label: Text('Prendre une photo', style: TextStyle(color: c.fg)),
                ),
              ),
              if (hasPhoto) ...[
                const SizedBox(height: 10),
                SizedBox(
                  height: 48,
                  child: TextButton.icon(
                    onPressed: () {
                      Navigator.pop(ctx);
                      unawaited(_removeProfilePhoto());
                    },
                    icon: const Icon(Icons.delete_outline_rounded, color: AppTheme.danger),
                    label: const Text('Retirer ma photo', style: TextStyle(color: AppTheme.danger)),
                  ),
                ),
              ],
              const SizedBox(height: 6),
              SizedBox(
                height: 44,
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

  Future<void> _saveProfile() async {
    setState(() => _savingProfile = true);
    final res = await widget.authService.updateProfile(
      displayName: _nameCtrl.text,
      phone: _phoneCtrl.text,
      campus: _campusCtrl.text,
    );
    if (!mounted) return;
    setState(() {
      _savingProfile = false;
      if (res['success'] == true) {
        _editingProfile = false;
      }
    });
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          res['success'] == true
              ? 'Coordonnées UPGC enregistrées.'
              : (res['message'] ?? 'Mise à jour impossible.').toString(),
        ),
        backgroundColor: res['success'] == true ? AppTheme.success : AppTheme.danger,
      ),
    );
  }

  static const MethodChannel _hceChannel = MethodChannel('ci.crouk.programas/nfc_hce');

  void _handleNotificationUrl(String url) {
    if (!mounted) return;
    final clean = url.trim().toLowerCase();
    if (clean.contains('radar')) {
      setState(() => _tabIndex = 2);
    } else if (clean.contains('ticket')) {
      setState(() => _tabIndex = 3);
    } else {
      setState(() => _tabIndex = 0);
    }
  }

  void _openNotifications() {
    unawaited(
      showNotificationsSheet(
        context: context,
        pushService: widget.pushService,
        onNavigateUrl: _handleNotificationUrl,
      ),
    );
  }

  Future<void> _activateNfcP2p() async {
    final user = widget.authService.currentUser;
    final mat = (user?.matricule ?? '').trim().toUpperCase();
    if (mat.isEmpty || mat.startsWith('FB-')) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Complétez d’abord votre vrai matricule UPGC dans votre profil.'),
          backgroundColor: AppTheme.danger,
        ),
      );
      return;
    }

    bool hceSupported = false;
    try {
      hceSupported = await _hceChannel.invokeMethod<bool>('isHceSupported') ?? false;
    } catch (_) {}

    if (!hceSupported) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('NFC Peer-to-Peer (HCE) non supporté sur cet appareil.'),
          backgroundColor: AppTheme.danger,
        ),
      );
      return;
    }

    try {
      await _hceChannel.invokeMethod('enableHce', {'matricule': mat});
    } catch (_) {}

    if (!mounted) return;
    final c = context.pColors;
    await showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: c.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
        title: Row(
          children: [
            const Icon(Icons.nfc_rounded, color: AppTheme.primary),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                'Mode Peer-to-Peer Actif',
                style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: c.fg),
              ),
            ),
          ],
        ),
        content: Text(
          'Votre téléphone diffuse désormais MAT:$mat en NFC Peer-to-Peer (sans carte).\n\nApprochez simplement le dos de votre téléphone de celui du contrôleur au tourniquet.',
          style: TextStyle(fontSize: 13.5, height: 1.45, color: c.fgSecondary),
        ),
        actions: [
          TextButton(
            onPressed: () async {
              try {
                await _hceChannel.invokeMethod('disableHce');
              } catch (_) {}
              if (ctx.mounted) Navigator.pop(ctx);
            },
            child: const Text('Désactiver'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Laisser actif'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: Listenable.merge([
        widget.canteenService,
        widget.ticketService,
        widget.authService,
        widget.pushService,
        widget.themeController,
      ]),
      builder: (context, _) {
        final c = context.pColors;
        final validCount = widget.ticketService.validTickets.length;
        final radarCount = widget.canteenService.radarSnapshot?.activeCount ?? 0;

        return Scaffold(
          backgroundColor: c.bg,
          extendBody: true,
          body: Column(
            children: [
              ProgramasNavbar(
                canteens: widget.canteenService.canteens,
                selectedCanteen: widget.canteenService.selectedCanteen,
                onSelectCanteen: widget.canteenService.selectCanteen,
                cartCount: widget.canteenService.cartCount,
                unreadNotificationsCount: widget.pushService.unreadCount,
                onOpenNotifications: _openNotifications,
                onOpenCart: _openCart,
                onOpenSupport: _openSupport,
                onLockApp: widget.authService.hasPin ? widget.onLockNow : _openPinSetup,
                isDark: widget.themeController.isDark,
                onToggleTheme: widget.themeController.toggle,
              ),
              ValueListenableBuilder<double>(
                valueListenable: _scrollProgress,
                builder: (_, progress, __) => IosScrollProgressBar(progress: progress),
              ),
              OfflineModeBanner(
                isOffline: widget.canteenService.isOffline,
                isRetrying: widget.canteenService.isLoading,
                onRetry: () => widget.canteenService.refreshAll(),
              ),
              Expanded(
                child: NotificationListener<ScrollNotification>(
                  onNotification: (notif) {
                    if (notif is ScrollUpdateNotification &&
                        notif.metrics.axis == Axis.vertical &&
                        notif.depth == 0) {
                      final max = notif.metrics.maxScrollExtent;
                      final next = max > 20 ? (notif.metrics.pixels / max).clamp(0.0, 1.0) : 0.0;
                      if ((next - _scrollProgress.value).abs() > 0.01) {
                        _scrollProgress.value = next;
                      }
                    }
                    return false;
                  },
                  child: IndexedStack(
                    index: _tabIndex,
                    children: [
                      _buildAccueilTab(),
                      _buildMenuTab(),
                      RadarTabView(canteenService: widget.canteenService),
                      TicketsScreen(
                        authService: widget.authService,
                        ticketService: widget.ticketService,
                        onGoToHomeBuy: () => setState(() {
                          _tabIndex = 0;
                          _scrollProgress.value = 0.0;
                        }),
                      ),
                      _buildProfilTab(),
                    ],
                  ),
                ),
              ),
            ],
          ),
          bottomNavigationBar: ProgramasBottomNav(
            activeIndex: _tabIndex,
            onSelect: (i) => setState(() {
              _tabIndex = i;
              _scrollProgress.value = 0.0;
            }),
            validTicketsCount: validCount,
            radarActiveCount: radarCount,
          ),
        );
      },
    );
  }

  Widget _buildAccueilTab() {
    final c = context.pColors;
    final user = widget.authService.currentUser;
    final canteen = widget.canteenService.selectedCanteen;
    final radar = widget.canteenService.radarSnapshot;
    final level = radar?.crowdLevel ?? canteen.crowdLevel;
    final statusDotColor = level == 'eleve'
        ? AppTheme.danger
        : level == 'moyen'
            ? AppTheme.warning
            : AppTheme.success;
    final activeCount = radar?.activeCount ?? 0;
    final waitMin = radar?.estimatedWaitMinutes ?? canteen.waitingTimeMinutes;

    return RefreshIndicator(
      color: AppTheme.primary,
      onRefresh: () async {
        await Future.wait([
          widget.canteenService.refreshAll(),
          widget.authService.syncProfile(),
        ]);
      },
      child: CupertinoScrollbar(
        thickness: 3,
        radius: const Radius.circular(8),
        child: ListView(
          physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
          padding: const EdgeInsets.only(bottom: 110),
          children: [
          // Live Animated Weather Sky extending under the navbar
          LiveWeatherSky(
            canteen: canteen,
            weather: widget.canteenService.weather,
            isRefreshing: widget.canteenService.isRefreshingWeather,
            onRefresh: () => widget.canteenService.fetchWeather(forceRefresh: true),
          ),

          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                // Pass Restau U + Commander des tickets
                TicketCounterBox(
                  user: user,
                  canteen: canteen,
                  ticketService: widget.ticketService,
                  onOpenMyTickets: () => setState(() => _tabIndex = 3),
                  onOpenTransfer: () => showTransferTicketDialog(
                    context: context,
                    ticketService: widget.ticketService,
                  ),
                  onPurchased: () => setState(() => _tabIndex = 3),
                ),

                // Mystery Dish Game (visible if a season is active/revealed)
                MysteryDishGameCard(canteenService: widget.canteenService),

                const SizedBox(height: 16),

                // Compact Live Radar 65m Banner Card (App.tsx lines 1735-1775)
                if (widget.canteenService.isLoading && radar == null)
                  const IosCardSkeleton(height: 86, borderRadius: 26)
                else
                  IosBounceTap(
                    pressedScale: 0.97,
                    child: IosCard(
                      padding: const EdgeInsets.all(16),
                      child: Row(
                        children: [
                          Container(
                            width: 44,
                            height: 44,
                            decoration: BoxDecoration(
                              color: statusDotColor.withValues(alpha: 0.14),
                              borderRadius: BorderRadius.circular(15),
                            ),
                            child: Icon(Icons.radar_rounded, color: statusDotColor, size: 22),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  children: [
                                    IosLiveSignalDot(color: statusDotColor, size: 7.5),
                                    const SizedBox(width: 4),
                                    Flexible(
                                      child: Text(
                                        'Radar 65 m · Temps réel',
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w800, letterSpacing: -0.2, color: c.fg),
                                      ),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 3),
                                Text(
                                  activeCount > 0
                                      ? '$activeCount étudiant(s) · ~$waitMin min · Midi ${canteen.openingHoursDejeuner}'
                                      : 'File fluide (~$waitMin min) · Midi ${canteen.openingHoursDejeuner}',
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w500, color: c.fgSecondary),
                                ),
                              ],
                            ),
                          ),
                          const SizedBox(width: 8),
                          IosBounceTap(
                            pressedScale: 0.90,
                            child: ElevatedButton(
                              onPressed: () {
                                HapticFeedback.lightImpact();
                                setState(() => _tabIndex = 2);
                              },
                              style: ElevatedButton.styleFrom(
                                minimumSize: const Size(44, 44),
                                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                              ),
                              child: const Text('Carte', style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w700)),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),

                const SizedBox(height: 16),

                // À propos de Programas Upgc + footer links
                HomeAboutProgramasSection(
                  onOpenMenu: () => setState(() => _tabIndex = 1),
                ),
              ],
            ),
          ),
        ],
        ),
      ),
    );
  }

  Widget _buildMenuTab() {
    final c = context.pColors;
    final canteen = widget.canteenService.selectedCanteen;
    final q = _menuSearchQuery.trim().toLowerCase();
    final filteredDishes = widget.canteenService.dishes.where((d) {
      if (d.mealType != _selectedMealType) return false;
      if (_selectedCategory != 'all' && d.category != _selectedCategory) return false;
      if (q.isNotEmpty) {
        final hay = '${d.name} ${d.description}'.toLowerCase();
        if (!hay.contains(q)) return false;
      }
      return true;
    }).toList();

    const categories = [
      (id: 'all', label: 'Tous'),
      (id: 'plat_principal', label: 'Plats chauds'),
      (id: 'entree', label: 'Entrées'),
      (id: 'dessert', label: 'Desserts'),
      (id: 'boisson', label: 'Boissons'),
    ];

    final isInitialLoading = widget.canteenService.isLoading && widget.canteenService.dishes.isEmpty;
    final swapKey = '$_selectedMealType|$_selectedCategory|$q|${isInitialLoading ? "loading" : filteredDishes.length}';

    return RefreshIndicator(
      color: AppTheme.primary,
      onRefresh: () => widget.canteenService.refreshAll(),
      child: CupertinoScrollbar(
        thickness: 3,
        radius: const Radius.circular(8),
        child: ListView(
          physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 110),
          children: [
            // Large Menu Title Header
            Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Menu du jour',
                        style: TextStyle(
                          fontSize: 34,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.6,
                          height: 1.05,
                          color: c.fg,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        '200 FCFA avec votre ticket CROU · ${canteen.name}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, letterSpacing: -0.2, color: c.fgSecondary),
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 8),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                  decoration: BoxDecoration(
                    color: c.surface,
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(color: c.border),
                  ),
                  child: Text(
                    '${filteredDishes.length} plat${filteredDishes.length > 1 ? 's' : ''}',
                    style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w800, color: c.fg),
                  ),
                ),
              ],
            ),

            const SizedBox(height: 14),

            // True gliding orange-pill Midi / Soir segmented switcher
            SlidingSegmentPill(
              items: const [
                SlidingSegmentItem(label: 'Midi · 11h30'),
                SlidingSegmentItem(label: 'Soir · 18h30'),
              ],
              selectedIndex: _selectedMealType == 'dejeuner' ? 0 : 1,
              onChanged: (idx) => setState(() {
                _selectedMealType = idx == 0 ? 'dejeuner' : 'diner';
              }),
              height: 44,
              fontSize: 14.5,
            ),

            const SizedBox(height: 12),

            // Search Input matching PWA
            Container(
              decoration: BoxDecoration(
                color: c.surface,
                borderRadius: BorderRadius.circular(18),
                border: Border.all(color: c.border),
              ),
              child: TextField(
                controller: _menuSearchCtrl,
                onChanged: (v) => setState(() => _menuSearchQuery = v),
                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.fg),
                decoration: InputDecoration(
                  hintText: 'Rechercher un plat...',
                  hintStyle: TextStyle(fontSize: 15, color: c.fgTertiary, fontWeight: FontWeight.w500),
                  prefixIcon: Icon(Icons.search_rounded, color: c.fgSecondary, size: 20),
                  suffixIcon: _menuSearchQuery.isNotEmpty
                      ? IconButton(
                          onPressed: () {
                            _menuSearchCtrl.clear();
                            setState(() => _menuSearchQuery = '');
                          },
                          icon: Icon(Icons.close_rounded, size: 18, color: c.fgSecondary),
                        )
                      : null,
                  filled: false,
                  border: InputBorder.none,
                  enabledBorder: InputBorder.none,
                  focusedBorder: InputBorder.none,
                  contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
                ),
              ),
            ),

            const SizedBox(height: 10),

            // Horizontal category filter pills with spring tap
            SizedBox(
              height: 40,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                physics: const BouncingScrollPhysics(),
                itemCount: categories.length,
                separatorBuilder: (_, __) => const SizedBox(width: 8),
                itemBuilder: (_, idx) {
                  final cat = categories[idx];
                  final active = _selectedCategory == cat.id;
                  return IosBounceTap(
                    pressedScale: 0.92,
                    child: GestureDetector(
                      onTap: () {
                        HapticFeedback.selectionClick();
                        setState(() => _selectedCategory = cat.id);
                      },
                      child: AnimatedContainer(
                        duration: const Duration(milliseconds: 220),
                        curve: const Cubic(0.22, 1.20, 0.36, 1.0),
                        padding: const EdgeInsets.symmetric(horizontal: 16),
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          color: active ? AppTheme.primary : c.surface,
                          borderRadius: BorderRadius.circular(20),
                          border: Border.all(color: active ? AppTheme.primary : c.border),
                          boxShadow: active
                              ? [
                                  BoxShadow(
                                    color: AppTheme.primary.withValues(alpha: 0.25),
                                    blurRadius: 10,
                                    offset: const Offset(0, 3),
                                  ),
                                ]
                              : null,
                        ),
                        child: Text(
                          cat.label,
                          style: TextStyle(
                            fontSize: 13.5,
                            fontWeight: FontWeight.w700,
                            color: active ? Colors.white : c.fg,
                          ),
                        ),
                      ),
                    ),
                  );
                },
              ),
            ),

            const SizedBox(height: 16),

            // Shimmer skeletons / Empty / Grid wrapped in SwapPresence
            IosSwapPresence(
              contentKey: swapKey,
              child: isInitialLoading
                  ? const IosDishSkeletonGrid(count: 4)
                  : filteredDishes.isEmpty
                      ? IosCard(
                          padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 34),
                          child: Column(
                            children: [
                              Container(
                                width: 60,
                                height: 60,
                                decoration: BoxDecoration(
                                  color: AppTheme.primary.withValues(alpha: 0.12),
                                  shape: BoxShape.circle,
                                ),
                                child: const Icon(Icons.restaurant_outlined, size: 28, color: AppTheme.primary),
                              ),
                              const SizedBox(height: 12),
                              Text(
                                q.isNotEmpty
                                    ? 'Aucun plat trouvé pour « $_menuSearchQuery ».'
                                    : 'Aucun plat publié pour le ${_selectedMealType == 'dejeuner' ? 'service du Midi' : 'service du Soir'}.',
                                textAlign: TextAlign.center,
                                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.fgSecondary),
                              ),
                              if (q.isEmpty &&
                                  ((_selectedMealType == 'dejeuner' &&
                                          widget.canteenService.dishes.any((d) => d.mealType == 'diner')) ||
                                      (_selectedMealType == 'diner' &&
                                          widget.canteenService.dishes.any((d) => d.mealType == 'dejeuner')))) ...[
                                const SizedBox(height: 14),
                                IosBounceTap(
                                  child: OutlinedButton(
                                    onPressed: () {
                                      HapticFeedback.lightImpact();
                                      setState(() {
                                        _selectedMealType = _selectedMealType == 'dejeuner' ? 'diner' : 'dejeuner';
                                      });
                                    },
                                    style: OutlinedButton.styleFrom(
                                      minimumSize: const Size(44, 44),
                                      side: BorderSide(color: c.border),
                                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                                    ),
                                    child: Text(
                                      _selectedMealType == 'dejeuner'
                                          ? 'Voir les plats du Soir'
                                          : 'Voir les plats du Midi',
                                      style: TextStyle(fontWeight: FontWeight.w700, color: c.fg),
                                    ),
                                  ),
                                ),
                              ],
                            ],
                          ),
                        )
                      : GridView.builder(
                          shrinkWrap: true,
                          physics: const NeverScrollableScrollPhysics(),
                          itemCount: filteredDishes.length,
                          gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                            crossAxisCount: 2,
                            mainAxisSpacing: 12,
                            crossAxisSpacing: 12,
                            childAspectRatio: 0.53,
                          ),
                          itemBuilder: (_, idx) {
                            final dish = filteredDishes[idx];
                            return DishCard(
                              dish: dish,
                              ratingSummary: widget.canteenService.ratingForDish(dish),
                              onSelectDetail: () => showDishDetailModal(
                                context: context,
                                dish: dish,
                                canteenService: widget.canteenService,
                                ticketService: widget.ticketService,
                                onTicketPurchased: () => setState(() => _tabIndex = 3),
                              ),
                              onQuickAdd: dish.isAvailable
                                  ? () {
                                      widget.canteenService.addToCart(dish);
                                      ScaffoldMessenger.of(context).showSnackBar(
                                        SnackBar(
                                          content: Text('${dish.name} ajouté au panier.'),
                                          duration: const Duration(seconds: 2),
                                        ),
                                      );
                                    }
                                  : null,
                            );
                          },
                        ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildProfilTab() {
    final c = context.pColors;
    final user = widget.authService.currentUser;
    final selectedCanteen = widget.canteenService.selectedCanteen;
    final canteens = widget.canteenService.canteens;
    final validCount = widget.ticketService.validTickets.length;

    return RefreshIndicator(
      color: AppTheme.primary,
      onRefresh: () => widget.authService.syncProfile(),
      child: CupertinoScrollbar(
        thickness: 3,
        radius: const Radius.circular(8),
        child: ListView(
          physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 110),
          children: [
          Text(
            'Profil',
            style: TextStyle(
              fontSize: 34,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.6,
              height: 1.05,
              color: c.fg,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            'Identité & paramètres CROU Korhogo',
            style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, letterSpacing: -0.2, color: c.fgSecondary),
          ),
          const SizedBox(height: 16),

          // Identity .ios-card + inline Mes coordonnées UPGC editor
          IosCard(
            padding: const EdgeInsets.all(20),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    GestureDetector(
                      onTap: _showPhotoOptionsSheet,
                      child: Stack(
                        clipBehavior: Clip.none,
                        children: [
                          StudentAvatar(
                            photoURL: user?.photoURL,
                            displayName: user?.displayName ?? 'Étudiant UPGC',
                            size: 64,
                            borderRadius: 20,
                          ),
                          Positioned(
                            bottom: -3,
                            right: -3,
                            child: Container(
                              width: 26,
                              height: 26,
                              decoration: BoxDecoration(
                                color: AppTheme.primary,
                                shape: BoxShape.circle,
                                border: Border.all(color: c.surface, width: 2),
                              ),
                              alignment: Alignment.center,
                              child: _uploadingPhoto
                                  ? const SizedBox(
                                      width: 12,
                                      height: 12,
                                      child: CircularProgressIndicator(
                                        strokeWidth: 2,
                                        color: Colors.white,
                                      ),
                                    )
                                  : const Icon(
                                      Icons.camera_alt_rounded,
                                      size: 13,
                                      color: Colors.white,
                                    ),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            user?.displayName ?? 'Étudiant UPGC',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 19.5, fontWeight: FontWeight.w800, letterSpacing: -0.3, color: c.fg),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            user?.matricule ?? '',
                            style: const TextStyle(
                              fontSize: 14.5,
                              fontFamily: 'monospace',
                              fontWeight: FontWeight.w700,
                              color: AppTheme.primary,
                            ),
                          ),
                          if (user?.email != null && user!.email!.isNotEmpty)
                            Text(
                              user.email!,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(fontSize: 13.5, color: c.fgSecondary),
                            ),
                        ],
                      ),
                    ),
                    TextButton(
                      style: TextButton.styleFrom(minimumSize: const Size(44, 44)),
                      onPressed: () {
                        setState(() {
                          _editingProfile = !_editingProfile;
                          if (_editingProfile) {
                            _nameCtrl.text = user?.displayName ?? '';
                            _phoneCtrl.text = user?.phone ?? '';
                            _campusCtrl.text = user?.campus ?? 'Campus UPGC Korhogo';
                          }
                        });
                      },
                      child: Text(
                        _editingProfile ? 'Fermer' : 'Modifier',
                        style: const TextStyle(fontWeight: FontWeight.w700, color: AppTheme.primary),
                      ),
                    ),
                  ],
                ),

                const SizedBox(height: 14),
                Divider(height: 1, color: c.border),
                const SizedBox(height: 12),

                Wrap(
                  spacing: 12,
                  runSpacing: 8,
                  children: [
                    _MiniIdentityMeta(icon: Icons.school_outlined, text: user?.campus ?? 'Campus UPGC Korhogo'),
                    if ((user?.phone ?? '').isNotEmpty)
                      _MiniIdentityMeta(icon: Icons.phone_outlined, text: user!.phone!),
                    _MiniIdentityMeta(
                      icon: Icons.confirmation_number_outlined,
                      text: '$validCount ticket${validCount > 1 ? 's' : ''} valide${validCount > 1 ? 's' : ''}',
                    ),
                  ],
                ),

                const SizedBox(height: 12),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    IosBounceTap(
                      pressedScale: 0.94,
                      child: OutlinedButton.icon(
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size(44, 44),
                        side: BorderSide(color: c.border),
                        backgroundColor: c.bg,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                        padding: const EdgeInsets.symmetric(horizontal: 14),
                      ),
                      onPressed: _uploadingPhoto ? null : _showPhotoOptionsSheet,
                      icon: _uploadingPhoto
                          ? const SizedBox(
                              width: 15,
                              height: 15,
                              child: CircularProgressIndicator(strokeWidth: 2, color: AppTheme.primary),
                            )
                          : const Icon(Icons.camera_alt_outlined, size: 17, color: AppTheme.primary),
                      label: Text(
                        _uploadingPhoto
                            ? 'Enregistrement...'
                            : (user?.photoURL ?? '').trim().isNotEmpty
                                ? 'Changer la photo'
                                : 'Ajouter une photo de profil',
                        style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.fg),
                      ),
                    ),
                    ),
                    if ((user?.photoURL ?? '').trim().isNotEmpty)
                      TextButton.icon(
                        style: TextButton.styleFrom(
                          minimumSize: const Size(44, 44),
                          backgroundColor: AppTheme.danger.withValues(alpha: 0.08),
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                          padding: const EdgeInsets.symmetric(horizontal: 12),
                        ),
                        onPressed: _uploadingPhoto ? null : _removeProfilePhoto,
                        icon: const Icon(Icons.delete_outline_rounded, size: 17, color: AppTheme.danger),
                        label: const Text(
                          'Retirer',
                          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: AppTheme.danger),
                        ),
                      ),
                  ],
                ),

                if (_editingProfile) ...[
                  const SizedBox(height: 16),
                  Divider(height: 1, color: c.border),
                  const SizedBox(height: 14),
                  Text(
                    'Mes coordonnées UPGC',
                    style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, letterSpacing: -0.2, color: c.fg),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _nameCtrl,
                    decoration: const InputDecoration(labelText: 'Nom et Prénoms'),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _phoneCtrl,
                    keyboardType: TextInputType.phone,
                    decoration: const InputDecoration(labelText: 'Téléphone (Wave / MoMo)'),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _campusCtrl,
                    decoration: const InputDecoration(labelText: 'Campus / UFR'),
                  ),
                  const SizedBox(height: 12),
                  SizedBox(
                    height: 48,
                    child: ElevatedButton(
                      onPressed: _savingProfile ? null : _saveProfile,
                      child: _savingProfile
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                            )
                          : const Text('Enregistrer mes informations'),
                    ),
                  ),
                ],
              ],
            ),
          ),

          const SizedBox(height: 14),

          // Preferred Resto U Card
          IosCard(
            padding: const EdgeInsets.all(18),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Restaurant universitaire favori',
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, letterSpacing: -0.2, color: c.fg),
                ),
                const SizedBox(height: 8),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 2),
                  decoration: BoxDecoration(
                    color: c.bg,
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(color: c.border),
                  ),
                  child: DropdownButtonHideUnderline(
                    child: DropdownButton<String>(
                      value: selectedCanteen.id,
                      isExpanded: true,
                      dropdownColor: c.surface,
                      style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w700, color: c.fg),
                      items: canteens
                          .map((item) => DropdownMenuItem(value: item.id, child: Text(item.name)))
                          .toList(),
                      onChanged: (id) {
                        final found = canteens.where((e) => e.id == id).firstOrNull;
                        if (found != null) widget.canteenService.selectCanteen(found);
                      },
                    ),
                  ),
                ),
              ],
            ),
          ),

          const SizedBox(height: 14),

          // Grouped .ios-card Settings & Actions List matching ProfileView.tsx
          IosCard(
            padding: EdgeInsets.zero,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(26),
              child: Column(
                children: [
                  // Apparence: Blanc | Noir pill toggle
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
                    child: Row(
                      children: [
                        Container(
                          width: 36,
                          height: 36,
                          decoration: BoxDecoration(
                            color: AppTheme.primary.withValues(alpha: 0.12),
                            borderRadius: BorderRadius.circular(11),
                          ),
                          child: Icon(
                            widget.themeController.isDark ? Icons.nightlight_round : Icons.wb_sunny_rounded,
                            size: 19,
                            color: AppTheme.primary,
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Text(
                            'Apparence',
                            style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, letterSpacing: -0.2, color: c.fg),
                          ),
                        ),
                        SizedBox(
                          width: 132,
                          child: SlidingSegmentPill(
                            items: const [
                              SlidingSegmentItem(label: 'Blanc'),
                              SlidingSegmentItem(label: 'Noir'),
                            ],
                            selectedIndex: widget.themeController.isDark ? 1 : 0,
                            onChanged: (idx) => widget.themeController.setTheme(
                              idx == 1 ? ThemeMode.dark : ThemeMode.light,
                            ),
                            height: 30,
                            outerRadius: 12,
                            pillRadius: 9,
                            padding: 3,
                            fontSize: 12.5,
                            trackColor: c.bg,
                          ),
                        ),
                      ],
                    ),
                  ),
                  Divider(height: 1, color: c.border),

                  _ProfileActionTile(
                    icon: Icons.confirmation_number_outlined,
                    title: 'Mes tickets & QR codes',
                    subtitle: '$validCount ticket${validCount > 1 ? 's' : ''} actif${validCount > 1 ? 's' : ''}',
                    onTap: () => setState(() => _tabIndex = 3),
                  ),
                  Divider(height: 1, color: c.border),

                  _ProfileActionTile(
                    icon: Icons.receipt_long_outlined,
                    title: 'Reçus & Dépenses du mois',
                    onTap: () => showReceiptsBottomSheet(
                      context: context,
                      ticketService: widget.ticketService,
                    ),
                  ),
                  Divider(height: 1, color: c.border),

                  _ProfileActionTile(
                    icon: Icons.send_rounded,
                    title: 'Offrir un ticket à un étudiant',
                    onTap: () => showTransferTicketDialog(
                      context: context,
                      ticketService: widget.ticketService,
                    ),
                  ),
                  Divider(height: 1, color: c.border),

                  _ProfileActionTile(
                    icon: Icons.nfc_rounded,
                    title: 'Pass Peer-to-Peer NFC (.mat)',
                    subtitle: 'Téléphone à téléphone sans carte (MAT:${user?.matricule ?? ''})',
                    onTap: _activateNfcP2p,
                  ),
                  Divider(height: 1, color: c.border),

                  if (widget.authService.hasPin) ...[
                    _ProfileActionTile(
                      icon: Icons.phonelink_lock_rounded,
                      title: 'Verrouiller l’app (Code PIN)',
                      onTap: widget.onLockNow,
                    ),
                    Divider(height: 1, color: c.border),
                  ],

                  _ProfileActionTile(
                    icon: Icons.lock_outline_rounded,
                    title: widget.authService.hasPin
                        ? 'Modifier mon code PIN (4 chiffres)'
                        : 'Créer un code PIN (4 chiffres)',
                    onTap: _openPinSetup,
                  ),
                  Divider(height: 1, color: c.border),

                  _ProfileActionTile(
                    icon: Icons.support_agent_rounded,
                    title: 'Assistance CROU Korhogo (M. Kouassi)',
                    onTap: _openSupport,
                  ),
                  Divider(height: 1, color: c.border),
                  _ProfileActionTile(
                    icon: Icons.open_in_browser_rounded,
                    title: 'Ouvrir le Dashboard Web (PWA)',
                    subtitle: 'Accéder à la version web de Programas',
                    onTap: () async {
                      final user = widget.authService.currentUser;
                      final syncToken = widget.authService.syncToken ?? '';
                      final mat = Uri.encodeComponent(user?.matricule ?? '');
                      final name = Uri.encodeComponent(user?.displayName ?? '');
                      final email = Uri.encodeComponent(user?.email ?? '');
                      final phone = Uri.encodeComponent(user?.phone ?? '');
                      final urlStr = 'https://programas-upgc.metroone110.workers.dev/?syncToken=$syncToken&matricule=$mat&name=$name&email=$email&phone=$phone';
                      final uri = Uri.parse(urlStr);
                      try {
                        var launched = await launchUrl(uri, mode: LaunchMode.externalApplication);
                        if (!launched) {
                          await launchUrl(uri, mode: LaunchMode.inAppBrowserView);
                        }
                      } catch (_) {}
                    },
                  ),
                  Divider(height: 1, color: c.border),

                  _ProfileActionTile(
                    icon: Icons.logout_rounded,
                    iconColor: AppTheme.danger,
                    titleColor: AppTheme.danger,
                    title: 'Se déconnecter',
                    onTap: () => _confirmLogout(context),
                  ),
                ],
              ),
            ),
          ),

          const SizedBox(height: 20),

          // Official CROU-K 3-Photo Gallery + About UPGC Stats
          const CroukOfficialGalleryAndAbout(),
        ],
        ),
      ),
    );
  }

  void _confirmLogout(BuildContext context) {
    final c = context.pColors;
    HapticFeedback.mediumImpact();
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
              Container(
                width: 38,
                height: 4,
                margin: const EdgeInsets.only(bottom: 16),
                decoration: BoxDecoration(
                  color: c.fgTertiary.withValues(alpha: 0.35),
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
              Text(
                'Se déconnecter ?',
                style: TextStyle(
                  fontSize: 19,
                  fontWeight: FontWeight.w800,
                  letterSpacing: -0.3,
                  color: c.fg,
                ),
              ),
              const SizedBox(height: 6),
              Text(
                'Vous devrez vous reconnecter pour accéder à vos tickets.',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 14.5,
                  color: c.fgSecondary,
                ),
              ),
              const SizedBox(height: 18),
              SizedBox(
                width: double.infinity,
                height: 50,
                child: FilledButton(
                  style: FilledButton.styleFrom(
                    backgroundColor: AppTheme.danger,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(16),
                    ),
                  ),
                  onPressed: () {
                    Navigator.pop(ctx);
                    widget.authService.logout();
                  },
                  child: const Text(
                    'Se déconnecter',
                    style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
                  ),
                ),
              ),
              const SizedBox(height: 10),
              SizedBox(
                width: double.infinity,
                height: 48,
                child: TextButton(
                  onPressed: () => Navigator.pop(ctx),
                  child: Text(
                    'Annuler',
                    style: TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.w700,
                      color: c.fg,
                    ),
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

class _MiniIdentityMeta extends StatelessWidget {
  final IconData icon;
  final String text;
  const _MiniIdentityMeta({required this.icon, required this.text});

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 14, color: AppTheme.primary),
        const SizedBox(width: 5),
        Text(text, style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.fgSecondary)),
      ],
    );
  }
}

class _ProfileActionTile extends StatelessWidget {
  final IconData icon;
  final Color? iconColor;
  final Color? titleColor;
  final String title;
  final String? subtitle;
  final VoidCallback onTap;

  const _ProfileActionTile({
    required this.icon,
    this.iconColor,
    this.titleColor,
    required this.title,
    this.subtitle,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final ic = iconColor ?? AppTheme.primary;
    return IosBounceTap(
      pressedScale: 0.97,
      child: InkWell(
      onTap: () {
        HapticFeedback.lightImpact();
        onTap();
      },
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 13),
        child: Row(
          children: [
            Container(
              width: 36,
              height: 36,
              decoration: BoxDecoration(
                color: ic.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(11),
              ),
              child: Icon(icon, size: 19, color: ic),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    style: TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.w700,
                      letterSpacing: -0.2,
                      color: titleColor ?? c.fg,
                    ),
                  ),
                  if (subtitle != null && subtitle!.isNotEmpty)
                    Text(
                      subtitle!,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13.5, color: c.fgSecondary),
                    ),
                ],
              ),
            ),
            Icon(Icons.chevron_right_rounded, size: 20, color: c.fgTertiary),
          ],
        ),
      ),
      ),
    );
  }
}
