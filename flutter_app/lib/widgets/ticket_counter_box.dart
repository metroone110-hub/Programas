import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import '../models/models.dart';
import '../services/ticket_service.dart';
import '../theme/app_theme.dart';
import 'ios_motion_kit.dart';

class _LiveServiceWindow {
  final bool isOpen;
  final String label;
  const _LiveServiceWindow(this.isOpen, this.label);
}

_LiveServiceWindow _getLiveCrouServiceWindow() {
  final now = DateTime.now();
  if (now.weekday == DateTime.sunday) {
    return const _LiveServiceWindow(false, 'Fermé le dimanche · Reprise lundi 11h30');
  }
  final mins = now.hour * 60 + now.minute;
  if (mins >= 11 * 60 + 30 && mins < 14 * 60 + 30) {
    return const _LiveServiceWindow(true, 'Service Midi ouvert · Jusqu’à 14h30');
  }
  if (mins >= 18 * 60 + 30 && mins < 21 * 60) {
    return const _LiveServiceWindow(true, 'Service Soir ouvert · Jusqu’à 21h00');
  }
  if (mins < 11 * 60 + 30) {
    return const _LiveServiceWindow(false, 'Prochain service · Midi à 11h30');
  }
  if (mins < 18 * 60 + 30) {
    return const _LiveServiceWindow(false, 'Prochain service · Soir à 18h30');
  }
  return const _LiveServiceWindow(false, 'Services terminés · Demain 11h30');
}

/// Authentic payment brand logo tile matching `PaymentLogoBadge.tsx`
class PaymentLogoBadge extends StatelessWidget {
  final String brand; // 'wave' | 'orange' | 'mtn' | 'moov' | 'djamo'
  final double size;

  const PaymentLogoBadge({super.key, required this.brand, this.size = 34});

  String get _asset {
    switch (brand) {
      case 'orange':
        return 'assets/images/pay_orange.png';
      case 'mtn':
        return 'assets/images/pay_mtn.png';
      case 'moov':
        return 'assets/images/pay_moov.png';
      case 'djamo':
        return 'assets/images/pay_djamo.jpg';
      case 'wave':
      default:
        return 'assets/images/pay_wave.jpg';
    }
  }

  Color get _bgColor {
    switch (brand) {
      case 'wave':
        return const Color(0xFF1DC4FF);
      case 'mtn':
        return const Color(0xFFFFCC00);
      case 'djamo':
        return const Color(0xFF0A0A0C);
      case 'orange':
      case 'moov':
      default:
        return Colors.white;
    }
  }

  @override
  Widget build(BuildContext context) {
    return Container(
      width: size,
      height: size,
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: _bgColor,
        borderRadius: BorderRadius.circular(11),
        border: Border.all(color: Colors.black.withValues(alpha: 0.08)),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.08),
            blurRadius: 4,
            offset: const Offset(0, 1),
          ),
        ],
      ),
      child: Image.asset(_asset, fit: BoxFit.cover),
    );
  }
}

/// Dual-card Home Hero matching `TicketCounterBox.tsx`:
/// 1) Perforated White Pass Card (`CROU KORHOGO · PASS RESTAU U`)
/// 2) `Commander des tickets` builder card with 5 packs & 5 Mobile Money logos
class TicketCounterBox extends StatefulWidget {
  final UserProfile? user;
  final Canteen canteen;
  final TicketService ticketService;
  final VoidCallback onOpenMyTickets;
  final VoidCallback onOpenTransfer;
  final VoidCallback onPurchased;

  const TicketCounterBox({
    super.key,
    required this.user,
    required this.canteen,
    required this.ticketService,
    required this.onOpenMyTickets,
    required this.onOpenTransfer,
    required this.onPurchased,
  });

  @override
  State<TicketCounterBox> createState() => _TicketCounterBoxState();
}

class _TicketCounterBoxState extends State<TicketCounterBox> {
  int _quantity = 1;
  String _selectedMethod = 'wave';
  bool _isOrdering = false;
  late _LiveServiceWindow _serviceWindow;
  Timer? _clockTimer;

  static const _methods = [
    (id: 'wave', label: 'Wave'),
    (id: 'orange', label: 'Orange'),
    (id: 'mtn', label: 'MTN'),
    (id: 'moov', label: 'Moov'),
    (id: 'djamo', label: 'Djamo'),
  ];

  @override
  void initState() {
    super.initState();
    _serviceWindow = _getLiveCrouServiceWindow();
    _clockTimer = Timer.periodic(const Duration(seconds: 30), (_) {
      if (mounted) setState(() => _serviceWindow = _getLiveCrouServiceWindow());
    });
  }

  @override
  void dispose() {
    _clockTimer?.cancel();
    super.dispose();
  }

  Future<void> _handleQuickOrder() async {
    HapticFeedback.mediumImpact();
    setState(() => _isOrdering = true);

    final hour = DateTime.now().hour;
    final quickDish = Dish(
      id: 'ticket-crou-repas',
      name: 'Ticket Repas CROU Korhogo',
      description: 'Ticket repas officiel subventionné à 200 FCFA',
      category: 'plat_principal',
      price: 200,
      regularPrice: 500,
      mealType: hour < 15 ? 'dejeuner' : 'diner',
      imageUrl: '',
      canteenId: widget.canteen.id,
    );

    final res = await widget.ticketService.createDexPayCheckout(
      dish: quickDish,
      quantity: _quantity,
      paymentMethod: _selectedMethod,
      canteen: widget.canteen,
    );

    if (!mounted) return;
    setState(() => _isOrdering = false);

    if (res['success'] != true) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(res['message']?.toString() ?? 'Erreur paiement DexPay.'),
          backgroundColor: AppTheme.danger,
        ),
      );
      return;
    }

    await showDexPayPollingModal(
      context: context,
      ticketService: widget.ticketService,
      items: [CartItem(dish: quickDish, quantity: _quantity)],
      canteen: widget.canteen,
      sessionId: res['sessionId']!.toString(),
      reference: res['reference']!.toString(),
      checkoutUrl: res['checkoutUrl']!.toString(),
      onSuccess: widget.onPurchased,
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final user = widget.user;
    final validCount =
        user?.savedTickets.where((t) => t.status == 'valid').length ?? 0;
    final baseAmount = _quantity * 200;
    final feesAmount = TicketService.computeDexPayFeesFcfa(_quantity);
    final grandTotal = TicketService.computeDexPayAmountFcfa(_quantity);
    final unitLabel = TicketService.computeEffectiveUnitLabel(_quantity);
    final activeMethodLabel =
        _methods.firstWhere((m) => m.id == _selectedMethod, orElse: () => _methods.first).label;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // 1. CARTE PASS RESTAU U — BLANCHE PERFORÉE (identique en Blanc & Noir)
        Container(
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(28),
            border: Border.all(color: Colors.black.withValues(alpha: 0.08)),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: 0.08),
                blurRadius: 32,
                offset: const Offset(0, 10),
              ),
            ],
          ),
          clipBehavior: Clip.antiAlias,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(22, 22, 22, 16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        const Expanded(
                          child: Text(
                            'CROU KORHOGO · PASS RESTAU U',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w800,
                              letterSpacing: 0.5,
                              color: AppTheme.primary,
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            IosLiveSignalDot(
                              color: _serviceWindow.isOpen
                                  ? const Color(0xFF10B981)
                                  : const Color(0xFF71717A),
                              size: 7,
                              active: _serviceWindow.isOpen,
                            ),
                            const SizedBox(width: 4),
                            Text(
                              _serviceWindow.isOpen ? 'Ouvert' : 'Fermé',
                              style: TextStyle(
                                fontSize: 12.5,
                                fontWeight: FontWeight.w700,
                                color: _serviceWindow.isOpen
                                    ? const Color(0xFF047857)
                                    : const Color(0xFF71717A),
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    GestureDetector(
                      onTap: validCount > 0 ? widget.onOpenMyTickets : null,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '$validCount ticket${validCount > 1 ? 's' : ''}',
                            style: const TextStyle(
                              fontSize: 40,
                              height: 1.06,
                              fontWeight: FontWeight.w800,
                              letterSpacing: -0.9,
                              color: Color(0xFF1D1D1F),
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            _serviceWindow.label,
                            style: const TextStyle(
                              fontSize: 15.5,
                              fontWeight: FontWeight.w600,
                              color: Color(0xFF52525B),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),

              PerforatedNotchDivider(
                notchColor: c.bg,
                dashColor: Colors.black.withValues(alpha: 0.16),
                upperHalfBg: Colors.white,
                lowerHalfBg: Colors.white,
              ),

              Padding(
                padding: const EdgeInsets.fromLTRB(22, 10, 22, 22),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Matricule · ${user?.matricule ?? ''}',
                      style: const TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w600,
                        color: Color(0xFF6E6E73),
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      user?.displayName ?? 'Étudiant UPGC',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 19.5,
                        fontWeight: FontWeight.w800,
                        color: Color(0xFF1D1D1F),
                      ),
                    ),
                    const SizedBox(height: 16),
                    Row(
                      children: [
                        Expanded(
                          child: IosBounceTap(
                            pressedScale: 0.94,
                            child: SizedBox(
                              height: 48,
                              child: ElevatedButton.icon(
                              onPressed: () {
                                HapticFeedback.lightImpact();
                                widget.onOpenMyTickets();
                              },
                              icon: const Icon(Icons.qr_code_2_rounded, size: 18),
                              label: const Text('Ouvrir QR', style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700)),
                              style: ElevatedButton.styleFrom(
                                backgroundColor: AppTheme.primary,
                                foregroundColor: Colors.white,
                                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                                padding: const EdgeInsets.symmetric(horizontal: 14),
                              ),
                            ),
                            ),
                          ),
                        ),
                        const SizedBox(width: 10),
                        IosBounceTap(
                          pressedScale: 0.94,
                          child: SizedBox(
                            height: 48,
                            child: Material(
                            color: const Color(0xFFF2F2F7),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(16),
                              side: BorderSide(color: Colors.black.withValues(alpha: 0.06)),
                            ),
                            child: InkWell(
                              borderRadius: BorderRadius.circular(16),
                              onTap: () {
                                HapticFeedback.lightImpact();
                                widget.onOpenTransfer();
                              },
                              child: const Padding(
                                padding: EdgeInsets.symmetric(horizontal: 16),
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Icon(Icons.send_rounded, size: 16, color: AppTheme.primary),
                                    SizedBox(width: 7),
                                    Text(
                                      'Offrir',
                                      style: TextStyle(
                                        fontSize: 15.5,
                                        fontWeight: FontWeight.w700,
                                        color: Color(0xFF1D1D1F),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),

        const SizedBox(height: 18),

        // 2. CARTE COMMANDER DES TICKETS
        IosCard(
          padding: const EdgeInsets.all(20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Commander des tickets',
                          style: TextStyle(
                            fontSize: 21,
                            fontWeight: FontWeight.w800,
                            letterSpacing: -0.4,
                            height: 1.15,
                            color: c.fg,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          'Choisissez une formule rapide ou ajustez la quantité',
                          style: TextStyle(fontSize: 13.5, color: c.fgSecondary, height: 1.3),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 10),
                  // Stepper
                  Container(
                    padding: const EdgeInsets.all(4),
                    decoration: BoxDecoration(
                      color: c.bg,
                      borderRadius: BorderRadius.circular(16),
                      border: Border.all(color: c.border),
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        _StepperBtn(
                          icon: Icons.remove_rounded,
                          bgColor: c.surface,
                          fgColor: c.fg,
                          borderColor: c.border,
                          onTap: () {
                            HapticFeedback.selectionClick();
                            setState(() => _quantity = (_quantity - 1).clamp(1, 50));
                          },
                        ),
                        SizedBox(
                          width: 34,
                          child: Text(
                            '$_quantity',
                            textAlign: TextAlign.center,
                            style: TextStyle(
                              fontSize: 17,
                              fontWeight: FontWeight.w800,
                              color: c.fg,
                            ),
                          ),
                        ),
                        _StepperBtn(
                          icon: Icons.add_rounded,
                          bgColor: AppTheme.primary,
                          fgColor: Colors.white,
                          onTap: () {
                            HapticFeedback.selectionClick();
                            setState(() => _quantity = (_quantity + 1).clamp(1, 50));
                          },
                        ),
                      ],
                    ),
                  ),
                ],
              ),

              const SizedBox(height: 16),

              // 5 Formules rapides (1 / 2 / 5 / 10 / 20 repas)
              Row(
                children: [1, 2, 5, 10, 20].map((qty) {
                  final active = _quantity == qty;
                  return Expanded(
                    child: Padding(
                      padding: EdgeInsets.only(right: qty == 20 ? 0 : 6),
                      child: IosBounceTap(
                        pressedScale: 0.91,
                        child: GestureDetector(
                          onTap: () {
                            HapticFeedback.selectionClick();
                            setState(() => _quantity = qty);
                          },
                        child: Container(
                          height: 76,
                          decoration: BoxDecoration(
                            color: active
                                ? AppTheme.primary.withValues(alpha: 0.12)
                                : c.bg.withValues(alpha: 0.65),
                            borderRadius: BorderRadius.circular(17),
                            border: Border.all(
                              color: active ? AppTheme.primary : c.border,
                              width: active ? 1.5 : 1,
                            ),
                          ),
                          child: Column(
                            mainAxisAlignment: MainAxisAlignment.center,
                            children: [
                              Text(
                                '$qty',
                                style: TextStyle(
                                  fontSize: 17,
                                  fontWeight: FontWeight.w800,
                                  color: active ? AppTheme.primary : c.fg,
                                  height: 1.0,
                                ),
                              ),
                              const SizedBox(height: 3),
                              Text(
                                'repas',
                                style: TextStyle(
                                  fontSize: 10.5,
                                  fontWeight: FontWeight.w500,
                                  color: c.fgSecondary,
                                  height: 1.0,
                                ),
                              ),
                              const SizedBox(height: 5),
                              Text(
                                '${formatFrenchInt(qty * 200)} F',
                                style: TextStyle(
                                  fontSize: 10.5,
                                  fontWeight: FontWeight.w700,
                                  color: active ? AppTheme.primary : c.fg,
                                  height: 1.0,
                                ),
                              ),
                            ],
                          ),
                        ),
                        ),
                      ),
                    ),
                  );
                }).toList(),
              ),

              const SizedBox(height: 16),

              // Récapitulatif DexPay
              Container(
                padding: const EdgeInsets.all(15),
                decoration: BoxDecoration(
                  color: c.bg,
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(color: c.border),
                ),
                child: Column(
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(
                          '$_quantity ticket${_quantity > 1 ? 's' : ''} × 200 F',
                          style: TextStyle(fontSize: 13.5, color: c.fgSecondary),
                        ),
                        Text(
                          '${formatFrenchInt(baseAmount)} FCFA',
                          style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: c.fg),
                        ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(
                          'Frais passerelle DexPay',
                          style: TextStyle(fontSize: 13.5, color: c.fgSecondary),
                        ),
                        Text(
                          '+${formatFrenchInt(feesAmount)} FCFA',
                          style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: c.fg),
                        ),
                      ],
                    ),
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 10),
                      child: Divider(height: 1, color: c.border),
                    ),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'Total à payer',
                              style: TextStyle(fontSize: 16.5, fontWeight: FontWeight.w700, color: c.fg),
                            ),
                            Text(
                              'Soit $unitLabel FCFA / repas',
                              style: TextStyle(fontSize: 11.5, color: c.fgSecondary),
                            ),
                          ],
                        ),
                        Text(
                          '${formatFrenchInt(grandTotal)} FCFA',
                          style: const TextStyle(
                            fontSize: 22,
                            fontWeight: FontWeight.w800,
                            color: AppTheme.primary,
                            letterSpacing: -0.4,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),

              const SizedBox(height: 16),

              // Moyen de paiement (5 vrais logos)
              Text(
                'Moyen de paiement',
                style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w700, color: c.fg),
              ),
              const SizedBox(height: 10),
              Row(
                children: _methods.map((m) {
                  final active = _selectedMethod == m.id;
                  return Expanded(
                    child: Padding(
                      padding: EdgeInsets.only(right: m.id == 'djamo' ? 0 : 6),
                      child: IosBounceTap(
                        pressedScale: 0.91,
                        child: GestureDetector(
                          onTap: () {
                            HapticFeedback.selectionClick();
                            setState(() => _selectedMethod = m.id);
                          },
                        child: Container(
                          height: 74,
                          decoration: BoxDecoration(
                            color: active
                                ? AppTheme.primary.withValues(alpha: 0.12)
                                : c.bg.withValues(alpha: 0.65),
                            borderRadius: BorderRadius.circular(17),
                            border: Border.all(
                              color: active ? AppTheme.primary : c.border,
                              width: active ? 1.5 : 1,
                            ),
                          ),
                          child: Column(
                            mainAxisAlignment: MainAxisAlignment.center,
                            children: [
                              PaymentLogoBadge(brand: m.id, size: 32),
                              const SizedBox(height: 6),
                              Text(
                                m.label,
                                style: TextStyle(
                                  fontSize: 11,
                                  fontWeight: FontWeight.w700,
                                  color: active ? AppTheme.primary : c.fg,
                                ),
                              ),
                            ],
                          ),
                        ),
                        ),
                      ),
                    ),
                  );
                }).toList(),
              ),

              const SizedBox(height: 16),

              // CTA Principal 56px
              IosBounceTap(
                pressedScale: 0.96,
                child: SizedBox(
                  height: 56,
                  child: ElevatedButton(
                  onPressed: _isOrdering ? null : _handleQuickOrder,
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppTheme.primary,
                    foregroundColor: Colors.white,
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
                    elevation: 0,
                  ),
                  child: _isOrdering
                      ? const SizedBox(
                          width: 22,
                          height: 22,
                          child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2.2),
                        )
                      : Row(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            const Icon(Icons.confirmation_number_outlined, size: 19),
                            const SizedBox(width: 8),
                            Flexible(
                              child: Text(
                                'Payer ${formatFrenchInt(grandTotal)} FCFA ($activeMethodLabel)',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(fontSize: 16.5, fontWeight: FontWeight.w700),
                              ),
                            ),
                            const SizedBox(width: 4),
                            const Icon(Icons.chevron_right_rounded, size: 20),
                          ],
                        ),
                  ),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class _StepperBtn extends StatelessWidget {
  final IconData icon;
  final Color bgColor;
  final Color fgColor;
  final Color? borderColor;
  final VoidCallback onTap;

  const _StepperBtn({
    required this.icon,
    required this.bgColor,
    required this.fgColor,
    this.borderColor,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return IosBounceTap(
      pressedScale: 0.86,
      child: Material(
      color: bgColor,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: borderColor != null ? BorderSide(color: borderColor!) : BorderSide.none,
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: SizedBox(
          width: 44,
          height: 44,
          child: Icon(icon, size: 18, color: fgColor),
        ),
      ),
      ),
    );
  }
}

/// Shared DexPay payment launcher + status polling sheet (used from Quick Order, Dish Detail, and Cart)
Future<void> showDexPayPollingModal({
  required BuildContext context,
  required TicketService ticketService,
  required List<CartItem> items,
  required Canteen canteen,
  required String sessionId,
  required String reference,
  required String checkoutUrl,
  required VoidCallback onSuccess,
}) async {
  if (checkoutUrl.isNotEmpty) {
    await launchUrl(Uri.parse(checkoutUrl), mode: LaunchMode.externalApplication);
  }
  if (!context.mounted) return;

  await showModalBottomSheet(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    builder: (ctx) => _DexPayAwaitSheet(
      ticketService: ticketService,
      items: items,
      canteen: canteen,
      sessionId: sessionId,
      reference: reference,
      checkoutUrl: checkoutUrl,
      onSuccess: onSuccess,
    ),
  );
}

class _DexPayAwaitSheet extends StatefulWidget {
  final TicketService ticketService;
  final List<CartItem> items;
  final Canteen canteen;
  final String sessionId;
  final String reference;
  final String checkoutUrl;
  final VoidCallback onSuccess;

  const _DexPayAwaitSheet({
    required this.ticketService,
    required this.items,
    required this.canteen,
    required this.sessionId,
    required this.reference,
    required this.checkoutUrl,
    required this.onSuccess,
  });

  @override
  State<_DexPayAwaitSheet> createState() => _DexPayAwaitSheetState();
}

class _DexPayAwaitSheetState extends State<_DexPayAwaitSheet> {
  Timer? _timer;
  String _statusMsg =
      'Validez le paiement dans Wave / Orange / MTN / Moov / Djamo puis revenez ici.';
  bool _checking = false;

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(seconds: 3), (_) => _checkNow());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _checkNow() async {
    if (_checking) return;
    _checking = true;
    final st = await widget.ticketService.checkDexPayStatus(
      sessionId: widget.sessionId,
      reference: widget.reference,
    );
    _checking = false;
    if (!mounted) return;

    final status = (st['status'] ?? '').toString().toLowerCase();
    if (status == 'success') {
      _timer?.cancel();
      final claim = await widget.ticketService.claimPaidItems(
        paymentId: widget.sessionId,
        reference: widget.reference,
        items: widget.items,
        canteen: widget.canteen,
      );
      if (!mounted) return;
      if (claim['success'] == true) {
        final totalQty = widget.items.fold<int>(0, (s, i) => s + i.quantity);
        Navigator.pop(context);
        widget.onSuccess();
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('$totalQty ticket(s) émis avec succès dans votre compte !'),
            backgroundColor: AppTheme.success,
          ),
        );
      } else {
        setState(() => _statusMsg = (claim['error'] ?? 'Erreur validation ticket.').toString());
      }
    } else if (status == 'failed') {
      _timer?.cancel();
      setState(() => _statusMsg = 'Paiement annulé ou refusé.');
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return Container(
      padding: EdgeInsets.fromLTRB(20, 20, 20, MediaQuery.of(context).padding.bottom + 24),
      decoration: BoxDecoration(
        color: c.surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(30)),
        border: Border(top: BorderSide(color: c.border)),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Center(
            child: Container(
              width: 40,
              height: 4,
              margin: const EdgeInsets.only(bottom: 16),
              decoration: BoxDecoration(
                color: c.fgTertiary.withValues(alpha: 0.4),
                borderRadius: BorderRadius.circular(2),
              ),
            ),
          ),
          Text(
            'Confirmation DexPay',
            style: TextStyle(fontSize: 19, fontWeight: FontWeight.w800, color: c.fg),
          ),
          const SizedBox(height: 14),
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: c.bg,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: c.border),
            ),
            child: Column(
              children: [
                const CircularProgressIndicator(color: AppTheme.primary),
                const SizedBox(height: 12),
                Text(
                  _statusMsg,
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 13.5, color: c.fgSecondary, height: 1.4),
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),
          ElevatedButton(
            onPressed: _checkNow,
            child: const Text('J’ai payé · Vérifier maintenant'),
          ),
          if (widget.checkoutUrl.isNotEmpty)
            TextButton(
              onPressed: () =>
                  launchUrl(Uri.parse(widget.checkoutUrl), mode: LaunchMode.externalApplication),
              child: const Text('Rouvrir la page de paiement'),
            ),
        ],
      ),
    );
  }
}
