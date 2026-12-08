import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'screens/admin_screen.dart';
import 'screens/home_screen.dart';
import 'screens/login_screen.dart';
import 'screens/pin_screen.dart';
import 'services/api_client.dart';
import 'services/auth_service.dart';
import 'services/canteen_service.dart';
import 'services/push_service.dart';
import 'services/ticket_service.dart';
import 'theme/app_theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await PushService.initializeFirebaseSafe();
  SystemChrome.setSystemUIOverlayStyle(
    const SystemUiOverlayStyle(
      statusBarColor: Colors.transparent,
      statusBarIconBrightness: Brightness.dark,
    ),
  );
  runApp(const ProgramasApp());
}

class ProgramasApp extends StatefulWidget {
  const ProgramasApp({super.key});

  @override
  State<ProgramasApp> createState() => _ProgramasAppState();
}

class _ProgramasAppState extends State<ProgramasApp> {
  late final ApiClient _apiClient;
  late final AuthService _authService;
  late final TicketService _ticketService;
  late final CanteenService _canteenService;
  late final PushService _pushService;
  late final ThemeController _themeController;
  bool _isPinUnlocked = false;

  @override
  void initState() {
    super.initState();
    _apiClient = ApiClient();
    _authService = AuthService(_apiClient);
    _ticketService = TicketService(_apiClient, _authService);
    _canteenService = CanteenService(_apiClient, _authService);
    _pushService = PushService(_apiClient, _authService);
    _themeController = ThemeController();
  }

  @override
  void dispose() {
    _pushService.dispose();
    _themeController.dispose();
    super.dispose();
  }

  void _syncSystemBar(bool isDark) {
    SystemChrome.setSystemUIOverlayStyle(
      SystemUiOverlayStyle(
        statusBarColor: Colors.transparent,
        statusBarIconBrightness: isDark ? Brightness.light : Brightness.dark,
        systemNavigationBarColor: isDark ? AppTheme.darkBackground : AppTheme.lightBackground,
        systemNavigationBarIconBrightness: isDark ? Brightness.light : Brightness.dark,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: Listenable.merge([_themeController, _authService]),
      builder: (context, _) {
        _syncSystemBar(_themeController.isDark);
        return MaterialApp(
          title: 'Programas • CROU Korhogo',
          debugShowCheckedModeBanner: false,
          theme: AppTheme.lightTheme,
          darkTheme: AppTheme.darkTheme,
          themeMode: _themeController.mode,
          scrollBehavior: const IosBouncingScrollBehavior(),
          home: _buildHome(context),
        );
      },
    );
  }

  Widget _buildHome(BuildContext context) {
    final isDark = _themeController.isDark;
    final c = isDark ? ProgramasColors.dark : ProgramasColors.light;

    if (!_authService.isInitialized) {
      return Scaffold(
        backgroundColor: c.bg,
        body: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              ClipRRect(
                borderRadius: BorderRadius.circular(20),
                child: Image.asset(
                  'assets/images/programas_logo.png',
                  width: 72,
                  height: 72,
                  errorBuilder: (_, __, ___) => Container(
                    width: 72,
                    height: 72,
                    decoration: BoxDecoration(
                      color: AppTheme.primary,
                      borderRadius: BorderRadius.circular(20),
                    ),
                    child: const Icon(Icons.restaurant_rounded, color: Colors.white, size: 34),
                  ),
                ),
              ),
              const SizedBox(height: 16),
              const SizedBox(
                width: 24,
                height: 24,
                child: CircularProgressIndicator(color: AppTheme.primary, strokeWidth: 2.5),
              ),
              const SizedBox(height: 12),
              Text(
                'Chargement de Programas CROU-K...',
                style: TextStyle(
                  fontSize: 13.5,
                  color: c.fgSecondary,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
          ),
        ),
      );
    }

    if (!_authService.isAuthenticated) {
      _isPinUnlocked = false;
      return LoginScreen(
        authService: _authService,
        themeController: _themeController,
      );
    }

    if (_authService.isBlocked) {
      return PinScreen(
        authService: _authService,
        onUnlocked: () => setState(() => _isPinUnlocked = true),
      );
    }

    if (_authService.isAdmin) {
      return AdminScreen(
        authService: _authService,
        ticketService: _ticketService,
        canteenService: _canteenService,
        pushService: _pushService,
      );
    }

    if (_authService.hasPin && !_isPinUnlocked) {
      return PinScreen(
        authService: _authService,
        onUnlocked: () => setState(() => _isPinUnlocked = true),
      );
    }

    return HomeScreen(
      authService: _authService,
      ticketService: _ticketService,
      canteenService: _canteenService,
      pushService: _pushService,
      themeController: _themeController,
      onLockNow: () => setState(() => _isPinUnlocked = false),
    );
  }
}
