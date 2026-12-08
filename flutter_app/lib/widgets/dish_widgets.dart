import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../models/models.dart';
import '../services/canteen_service.dart';
import '../services/ticket_service.dart';
import '../theme/app_theme.dart';
import 'ios_motion_kit.dart';
import 'ticket_counter_box.dart';
import 'turnstile_widget.dart';

/// 2-column Dish Card matching `DishCard.tsx`
class DishCard extends StatefulWidget {
  final Dish dish;
  final DishRatingSummary? ratingSummary;
  final VoidCallback onSelectDetail;
  final VoidCallback? onQuickAdd;

  const DishCard({
    super.key,
    required this.dish,
    this.ratingSummary,
    required this.onSelectDetail,
    this.onQuickAdd,
  });

  @override
  State<DishCard> createState() => _DishCardState();
}

class _DishCardState extends State<DishCard> {
  bool _isFavorite = false;
  bool _justAdded = false;

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final dish = widget.dish;
    final rating = widget.ratingSummary;

    return IosBounceTap(
      pressedScale: 0.955,
      child: GestureDetector(
        onTap: () {
          HapticFeedback.lightImpact();
          widget.onSelectDetail();
        },
      child: Opacity(
        opacity: dish.isAvailable ? 1.0 : 0.65,
        child: IosCard(
          radius: 24,
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // Top Meta + Heart
              Row(
                children: [
                  Expanded(
                    child: Text.rich(
                      TextSpan(
                        children: [
                          TextSpan(
                            text: dish.mealType == 'dejeuner' ? 'Midi' : 'Soir',
                            style: TextStyle(fontWeight: FontWeight.w800, color: c.fg),
                          ),
                          TextSpan(
                            text: ' · ${dish.categoryLabel}',
                            style: TextStyle(fontWeight: FontWeight.w500, color: c.fgSecondary),
                          ),
                        ],
                      ),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontSize: 12.5),
                    ),
                  ),
                  IosBounceTap(
                    pressedScale: 0.80,
                    child: GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onTap: () {
                        HapticFeedback.lightImpact();
                        setState(() => _isFavorite = !_isFavorite);
                      },
                      child: Padding(
                        padding: const EdgeInsets.all(4),
                        child: AnimatedScale(
                          scale: _isFavorite ? 1.12 : 1.0,
                          duration: const Duration(milliseconds: 220),
                          curve: Curves.easeOutBack,
                          child: Icon(
                            _isFavorite ? Icons.favorite_rounded : Icons.favorite_border_rounded,
                            size: 17,
                            color: _isFavorite ? const Color(0xFFEF4444) : c.fgSecondary,
                          ),
                        ),
                      ),
                    ),
                  ),
                ],
              ),

              const SizedBox(height: 8),

              // Square Artwork
              AspectRatio(
                aspectRatio: 1,
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(18),
                  child: dish.hasAdminPhoto
                      ? IosNetworkImageWithShimmer(
                          url: dish.imageUrl,
                          fit: BoxFit.cover,
                          errorBuilder: (_, __, ___) => _DarkDishPoster(dish: dish),
                        )
                      : _DarkDishPoster(dish: dish),
                ),
              ),

              const SizedBox(height: 10),

              // Dish Title & 2-line desc
              Text(
                dish.name,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 16.5, fontWeight: FontWeight.w800, letterSpacing: -0.25, color: c.fg),
              ),
              const SizedBox(height: 3),
              Expanded(
                child: Text(
                  dish.description.isNotEmpty
                      ? dish.description
                      : 'Plat cuisiné et servi au restaurant universitaire du CROU Korhogo.',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 13.5, color: c.fgSecondary, height: 1.35),
                ),
              ),

              const SizedBox(height: 8),
              Divider(height: 1, color: c.border),
              const SizedBox(height: 8),

              // Price + Quick Add button
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          '200 FCFA',
                          style: TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.w800,
                            color: AppTheme.primary,
                            height: 1.0,
                          ),
                        ),
                        const SizedBox(height: 3),
                        Row(
                          children: [
                            Text(
                              dish.isAvailable ? '1 ticket' : 'Épuisé',
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                                color: c.fgSecondary,
                              ),
                            ),
                            if (rating != null && rating.totalVotes > 0) ...[
                              Text(' · ', style: TextStyle(fontSize: 10.5, color: c.fgSecondary)),
                              const Icon(Icons.thumb_up_alt_rounded, size: 11, color: Color(0xFF10B981)),
                              const SizedBox(width: 2),
                              Text(
                                '${rating.satisfactionPercent}%',
                                style: TextStyle(
                                  fontSize: 10.5,
                                  fontWeight: FontWeight.w800,
                                  color: c.fg,
                                ),
                              ),
                            ],
                          ],
                        ),
                      ],
                    ),
                  ),
                  if (dish.isAvailable && widget.onQuickAdd != null)
                    IosBounceTap(
                      pressedScale: 0.84,
                      child: GestureDetector(
                        onTap: () {
                        HapticFeedback.mediumImpact();
                        widget.onQuickAdd?.call();
                        setState(() => _justAdded = true);
                        Timer(const Duration(milliseconds: 900), () {
                          if (mounted) setState(() => _justAdded = false);
                        });
                      },
                      child: AnimatedContainer(
                        duration: const Duration(milliseconds: 180),
                        width: 40,
                        height: 40,
                        decoration: BoxDecoration(
                          color: _justAdded ? const Color(0xFF10B981) : AppTheme.primary,
                          borderRadius: BorderRadius.circular(11),
                        ),
                        child: Icon(
                          _justAdded ? Icons.check_rounded : Icons.add_rounded,
                          color: Colors.white,
                          size: 18,
                        ),
                      ),
                    ),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
      ),
    );
  }
}

class _DarkDishPoster extends StatelessWidget {
  final Dish dish;
  const _DarkDishPoster({required this.dish});

  @override
  Widget build(BuildContext context) {
    final slot = dish.mealType == 'dejeuner' ? '11h30 – 14h30' : '18h30 – 21h00';
    return Container(
      color: const Color(0xFF161619),
      padding: const EdgeInsets.all(12),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                decoration: BoxDecoration(
                  color: AppTheme.primary,
                  borderRadius: BorderRadius.circular(6),
                ),
                child: Text(
                  dish.mealType == 'dejeuner' ? 'Midi' : 'Soir',
                  style: const TextStyle(color: Colors.white, fontSize: 10.5, fontWeight: FontWeight.w800),
                ),
              ),
              const Text(
                'CROU-K',
                style: TextStyle(color: Color(0xFFA1A1AA), fontSize: 10.5, fontWeight: FontWeight.w600),
              ),
            ],
          ),
          Column(
            children: [
              Text(
                dish.name,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 14,
                  fontWeight: FontWeight.w800,
                  height: 1.2,
                ),
              ),
              const SizedBox(height: 3),
              Text(
                slot,
                style: const TextStyle(color: Color(0xFFA1A1AA), fontSize: 10.5),
              ),
            ],
          ),
          const Text(
            'Resto U UPGC',
            style: TextStyle(color: Color(0xFFA1A1AA), fontSize: 10.5),
          ),
        ],
      ),
    );
  }
}

/// Dish Detail Bottom Sheet matching `DishDetailModal.tsx`
Future<void> showDishDetailModal({
  required BuildContext context,
  required Dish dish,
  required CanteenService canteenService,
  required TicketService ticketService,
  required VoidCallback onTicketPurchased,
}) async {
  await showModalBottomSheet(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    builder: (_) => _DishDetailSheet(
      dish: dish,
      canteenService: canteenService,
      ticketService: ticketService,
      onTicketPurchased: onTicketPurchased,
    ),
  );
}

class _DishDetailSheet extends StatefulWidget {
  final Dish dish;
  final CanteenService canteenService;
  final TicketService ticketService;
  final VoidCallback onTicketPurchased;

  const _DishDetailSheet({
    required this.dish,
    required this.canteenService,
    required this.ticketService,
    required this.onTicketPurchased,
  });

  @override
  State<_DishDetailSheet> createState() => _DishDetailSheetState();
}

class _DishDetailSheetState extends State<_DishDetailSheet> {
  String? _submittingVote;
  bool _buyingNow = false;
  String? _turnstileToken;
  int _turnstileResetNonce = 0;

  String _todayLabelFr() {
    final now = DateTime.now();
    const days = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
    const months = [
      'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
      'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'
    ];
    return '${days[(now.weekday - 1) % 7]} ${now.day} ${months[(now.month - 1) % 12]}';
  }

  Future<void> _vote(String v) async {
    if (_submittingVote != null) return;
    HapticFeedback.lightImpact();
    setState(() => _submittingVote = v);
    await widget.canteenService.rateDish(dish: widget.dish, vote: v);
    if (mounted) setState(() => _submittingVote = null);
  }

  Future<void> _instantBuy() async {
    HapticFeedback.mediumImpact();
    setState(() => _buyingNow = true);
    final res = await widget.ticketService.createDexPayCheckout(
      dish: widget.dish,
      quantity: 1,
      paymentMethod: 'wave',
      canteen: widget.canteenService.selectedCanteen,
      turnstileToken: _turnstileToken,
    );
    if (!mounted) return;
    setState(() {
      _buyingNow = false;
      if (res['success'] != true) {
        _turnstileToken = null;
        _turnstileResetNonce++;
      }
    });
    if (res['success'] != true) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(res['message']?.toString() ?? 'Erreur DexPay.'),
          backgroundColor: AppTheme.danger,
        ),
      );
      return;
    }
    Navigator.pop(context);
    await showDexPayPollingModal(
      context: context,
      ticketService: widget.ticketService,
      items: [CartItem(dish: widget.dish, quantity: 1)],
      canteen: widget.canteenService.selectedCanteen,
      sessionId: res['sessionId']!.toString(),
      reference: res['reference']!.toString(),
      checkoutUrl: res['checkoutUrl']!.toString(),
      onSuccess: widget.onTicketPurchased,
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final dish = widget.dish;

    return AnimatedBuilder(
      animation: widget.canteenService,
      builder: (context, _) {
        final rating = widget.canteenService.ratingForDish(dish);
        return Container(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.90),
          decoration: BoxDecoration(
            color: c.surface,
            borderRadius: const BorderRadius.vertical(top: Radius.circular(30)),
            border: Border(top: BorderSide(color: c.border)),
          ),
          clipBehavior: Clip.antiAlias,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              // Hero image 230px
              SizedBox(
                height: 230,
                width: double.infinity,
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    if (dish.hasAdminPhoto)
                      IosNetworkImageWithShimmer(
                        url: dish.imageUrl,
                        fit: BoxFit.cover,
                        errorBuilder: (_, __, ___) => _DarkDishPoster(dish: dish),
                      )
                    else
                      Container(
                        color: const Color(0xFF18181B),
                        padding: const EdgeInsets.all(24),
                        child: Column(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            const Text(
                              'CROU KORHOGO · CUISINE OFFICIELLE',
                              style: TextStyle(
                                fontSize: 11.5,
                                fontWeight: FontWeight.w800,
                                letterSpacing: 1.0,
                                color: AppTheme.primary,
                              ),
                            ),
                            Text(
                              dish.name,
                              textAlign: TextAlign.center,
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 22,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                            const Text(
                              'Restaurant Universitaire UPGC',
                              style: TextStyle(color: Color(0xFFA1A1AA), fontSize: 12),
                            ),
                          ],
                        ),
                      ),

                    // Dark scrim
                    Container(
                      decoration: const BoxDecoration(
                        gradient: LinearGradient(
                          begin: Alignment.topCenter,
                          end: Alignment.bottomCenter,
                          colors: [Color(0x4D000000), Colors.transparent, Color(0xCC000000)],
                        ),
                      ),
                    ),

                    // Top Share & Close
                    Positioned(
                      top: 14,
                      left: 14,
                      child: _CircleOverlayBtn(
                        icon: Icons.share_rounded,
                        onTap: () {
                          Clipboard.setData(
                            ClipboardData(text: '${dish.name} — Menu CROU Korhogo (200 FCFA)'),
                          );
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(content: Text('Lien du plat copié dans le presse-papiers.')),
                          );
                        },
                      ),
                    ),
                    Positioned(
                      top: 14,
                      right: 14,
                      child: _CircleOverlayBtn(
                        icon: Icons.close_rounded,
                        onTap: () => Navigator.pop(context),
                      ),
                    ),

                    // Bottom Price
                    const Positioned(
                      bottom: 14,
                      left: 18,
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.baseline,
                        textBaseline: TextBaseline.alphabetic,
                        children: [
                          Text(
                            '200 FCFA',
                            style: TextStyle(
                              color: Colors.white,
                              fontSize: 27,
                              fontWeight: FontWeight.w800,
                              letterSpacing: -0.5,
                            ),
                          ),
                          SizedBox(width: 8),
                          Text(
                            '500 FCFA',
                            style: TextStyle(
                              color: Color(0xB3FFFFFF),
                              fontSize: 13.5,
                              decoration: TextDecoration.lineThrough,
                            ),
                          ),
                          SizedBox(width: 8),
                          Text(
                            'Subventionné',
                            style: TextStyle(
                              color: Color(0xFF34D399),
                              fontSize: 12,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),

              // Body
              Flexible(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.fromLTRB(20, 18, 20, 12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          const Icon(Icons.calendar_today_rounded, size: 13.5, color: AppTheme.primary),
                          const SizedBox(width: 5),
                          Text(
                            _todayLabelFr(),
                            style: const TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w700,
                              color: AppTheme.primary,
                            ),
                          ),
                          const Padding(
                            padding: EdgeInsets.symmetric(horizontal: 6),
                            child: Text('·', style: TextStyle(color: AppTheme.primary, fontWeight: FontWeight.w800)),
                          ),
                          const Icon(Icons.access_time_rounded, size: 13.5, color: AppTheme.primary),
                          const SizedBox(width: 4),
                          Text(
                            dish.mealType == 'dejeuner' ? '11h30 – 14h30' : '18h30 – 21h00',
                            style: const TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w700,
                              color: AppTheme.primary,
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      Text(
                        dish.name,
                        style: TextStyle(
                          fontSize: 23,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.4,
                          color: c.fg,
                          height: 1.15,
                        ),
                      ),
                      const SizedBox(height: 8),
                      Text(
                        dish.description.isNotEmpty
                            ? dish.description
                            : 'Plat cuisiné selon les normes sanitaires et nutritionnelles du CROU Korhogo.',
                        style: TextStyle(fontSize: 15, color: c.fgSecondary, height: 1.45),
                      ),
                      const SizedBox(height: 14),
                      Container(
                        padding: const EdgeInsets.all(14),
                        decoration: BoxDecoration(
                          color: c.bg,
                          borderRadius: BorderRadius.circular(18),
                          border: Border.all(color: c.border),
                        ),
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            const Icon(Icons.info_outline_rounded, size: 19, color: AppTheme.primary),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Text(
                                'Les plats sont servis sur présentation d’un Ticket Repas CROU (200 FCFA) au tourniquet.',
                                style: TextStyle(fontSize: 13.5, color: c.fgSecondary, height: 1.35),
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 12),
                      Container(
                        padding: const EdgeInsets.all(14),
                        decoration: BoxDecoration(
                          color: c.bg,
                          borderRadius: BorderRadius.circular(18),
                          border: Border.all(color: c.border),
                        ),
                        child: Row(
                          children: [
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    'Avis étudiants',
                                    style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w800, color: c.fg),
                                  ),
                                  const SizedBox(height: 2),
                                  Text(
                                    rating != null && rating.totalVotes > 0
                                        ? '${rating.satisfactionPercent}% satisfaits · ${rating.totalVotes} avis'
                                        : 'Aucun avis pour ce plat',
                                    style: TextStyle(fontSize: 12.5, color: c.fgSecondary),
                                  ),
                                ],
                              ),
                            ),
                            _VoteBox(
                              icon: Icons.thumb_up_alt_outlined,
                              onTap: () => _vote('up'),
                              loading: _submittingVote == 'up',
                            ),
                            const SizedBox(width: 8),
                            _VoteBox(
                              icon: Icons.thumb_down_alt_outlined,
                              onTap: () => _vote('down'),
                              loading: _submittingVote == 'down',
                            ),
                          ],
                        ),
                      ),
                      if (dish.isAvailable) ...[
                        const SizedBox(height: 14),
                        CloudflareTurnstileWidget(
                          api: widget.ticketService.api,
                          action: 'recharge',
                          resetNonce: _turnstileResetNonce,
                          onTokenChanged: (t) => _turnstileToken = t,
                        ),
                      ],
                    ],
                  ),
                ),
              ),

              // Bottom Action Bar
              SafeArea(
                top: false,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(20, 8, 20, 14),
                  child: Row(
                    children: [
                      SizedBox(
                        width: 54,
                        height: 54,
                        child: OutlinedButton(
                          onPressed: dish.isAvailable
                              ? () {
                                  HapticFeedback.mediumImpact();
                                  widget.canteenService.addToCart(dish);
                                  Navigator.pop(context);
                                  ScaffoldMessenger.of(context).showSnackBar(
                                    SnackBar(content: Text('${dish.name} ajouté au panier.')),
                                  );
                                }
                              : null,
                          style: OutlinedButton.styleFrom(
                            padding: EdgeInsets.zero,
                            side: BorderSide(color: c.border),
                            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
                          ),
                          child: Icon(Icons.shopping_bag_outlined, color: c.fg, size: 22),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: SizedBox(
                          height: 54,
                          child: ElevatedButton(
                            onPressed: (!dish.isAvailable || _buyingNow) ? null : _instantBuy,
                            style: ElevatedButton.styleFrom(
                              backgroundColor: AppTheme.primary,
                              foregroundColor: Colors.white,
                              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
                            ),
                            child: _buyingNow
                                ? const SizedBox(
                                    width: 20,
                                    height: 20,
                                    child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                                  )
                                : Text(
                                    dish.isAvailable ? 'Prendre un ticket (200 F)' : 'Plat épuisé',
                                    style: const TextStyle(fontSize: 15.5, fontWeight: FontWeight.w800),
                                  ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _CircleOverlayBtn extends StatelessWidget {
  final IconData icon;
  final VoidCallback onTap;
  const _CircleOverlayBtn({required this.icon, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return IosBounceTap(
      pressedScale: 0.85,
      child: GestureDetector(
        onTap: onTap,
        child: Container(
        width: 40,
        height: 40,
        decoration: BoxDecoration(
          color: const Color(0xB3000000),
          shape: BoxShape.circle,
          border: Border.all(color: const Color(0x33FFFFFF)),
        ),
        child: Icon(icon, color: Colors.white, size: 19),
      ),
      ),
    );
  }
}

class _VoteBox extends StatelessWidget {
  final IconData icon;
  final VoidCallback onTap;
  final bool loading;
  const _VoteBox({required this.icon, required this.onTap, this.loading = false});

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return Material(
      color: c.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(13),
        side: BorderSide(color: c.border),
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(13),
        onTap: loading ? null : onTap,
        child: SizedBox(
          width: 44,
          height: 44,
          child: loading
              ? const Center(child: SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)))
              : Icon(icon, size: 18, color: c.fg),
        ),
      ),
    );
  }
}

/// Cart Drawer Bottom Sheet matching `CartDrawer.tsx`
Future<void> showCartDrawerModal({
  required BuildContext context,
  required CanteenService canteenService,
  required TicketService ticketService,
  required VoidCallback onOpenTransfer,
  required VoidCallback onPurchased,
}) async {
  await showModalBottomSheet(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    builder: (_) => _CartDrawerSheet(
      canteenService: canteenService,
      ticketService: ticketService,
      onOpenTransfer: onOpenTransfer,
      onPurchased: onPurchased,
    ),
  );
}

class _CartDrawerSheet extends StatefulWidget {
  final CanteenService canteenService;
  final TicketService ticketService;
  final VoidCallback onOpenTransfer;
  final VoidCallback onPurchased;

  const _CartDrawerSheet({
    required this.canteenService,
    required this.ticketService,
    required this.onOpenTransfer,
    required this.onPurchased,
  });

  @override
  State<_CartDrawerSheet> createState() => _CartDrawerSheetState();
}

class _CartDrawerSheetState extends State<_CartDrawerSheet> {
  String _method = 'wave';
  bool _checkingOut = false;
  String? _turnstileToken;
  int _turnstileResetNonce = 0;

  Future<void> _checkout() async {
    final items = widget.canteenService.cartItems;
    if (items.isEmpty || _checkingOut) return;
    HapticFeedback.mediumImpact();
    setState(() => _checkingOut = true);

    final res = await widget.ticketService.createDexPayCheckoutForItems(
      items: items,
      paymentMethod: _method,
      canteen: widget.canteenService.selectedCanteen,
      turnstileToken: _turnstileToken,
    );
    if (!mounted) return;
    setState(() {
      _checkingOut = false;
      if (res['success'] != true) {
        _turnstileToken = null;
        _turnstileResetNonce++;
      }
    });

    if (res['success'] != true) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(res['message']?.toString() ?? 'Erreur paiement DexPay.'),
          backgroundColor: AppTheme.danger,
        ),
      );
      return;
    }

    final snapshotItems = List<CartItem>.from(items);
    Navigator.pop(context);
    await showDexPayPollingModal(
      context: context,
      ticketService: widget.ticketService,
      items: snapshotItems,
      canteen: widget.canteenService.selectedCanteen,
      sessionId: res['sessionId']!.toString(),
      reference: res['reference']!.toString(),
      checkoutUrl: res['checkoutUrl']!.toString(),
      onSuccess: () {
        widget.canteenService.clearCart();
        widget.onPurchased();
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return AnimatedBuilder(
      animation: widget.canteenService,
      builder: (context, _) {
        final items = widget.canteenService.cartItems;
        final totalQty = widget.canteenService.cartCount;
        final base = totalQty * 200;
        final fees = totalQty > 0 ? TicketService.computeDexPayFeesFcfa(totalQty) : 0;
        final grand = totalQty > 0 ? TicketService.computeDexPayAmountFcfa(totalQty) : 0;

        return Container(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.88),
          decoration: BoxDecoration(
            color: c.surface,
            borderRadius: const BorderRadius.vertical(top: Radius.circular(30)),
            border: Border(top: BorderSide(color: c.border)),
          ),
          child: SafeArea(
            top: false,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Padding(
                  padding: const EdgeInsets.only(top: 10, bottom: 4),
                  child: Container(
                    width: 40,
                    height: 5,
                    decoration: BoxDecoration(
                      color: c.fgTertiary.withValues(alpha: 0.4),
                      borderRadius: BorderRadius.circular(3),
                    ),
                  ),
                ),
                // Header
                Padding(
                  padding: const EdgeInsets.fromLTRB(20, 8, 16, 14),
                  child: Row(
                    children: [
                      Container(
                        width: 40,
                        height: 40,
                        decoration: BoxDecoration(
                          color: AppTheme.primary,
                          borderRadius: BorderRadius.circular(14),
                        ),
                        child: const Icon(Icons.shopping_bag_outlined, color: Colors.white, size: 20),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text('Panier CROU', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: c.fg)),
                            Text(
                              '$totalQty ticket${totalQty > 1 ? 's' : ''} · 200 FCFA / unité',
                              style: TextStyle(fontSize: 13, color: c.fgSecondary),
                            ),
                          ],
                        ),
                      ),
                      IconButton(
                        onPressed: () => Navigator.pop(context),
                        icon: Icon(Icons.close_rounded, color: c.fg),
                      ),
                    ],
                  ),
                ),
                Divider(height: 1, color: c.border),

                if (items.isEmpty)
                  Padding(
                    padding: const EdgeInsets.all(28),
                    child: Column(
                      children: [
                        Container(
                          width: 64,
                          height: 64,
                          decoration: BoxDecoration(
                            color: c.bg,
                            borderRadius: BorderRadius.circular(20),
                          ),
                          child: const Icon(Icons.shopping_bag_outlined, color: AppTheme.primary, size: 30),
                        ),
                        const SizedBox(height: 14),
                        Text('Votre panier est vide', style: TextStyle(fontSize: 19, fontWeight: FontWeight.w800, color: c.fg)),
                        const SizedBox(height: 6),
                        Text(
                          'Sélectionnez des plats au menu du jour pour commander vos tickets repas à 200 FCFA.',
                          textAlign: TextAlign.center,
                          style: TextStyle(fontSize: 14, color: c.fgSecondary),
                        ),
                        const SizedBox(height: 18),
                        SizedBox(
                          width: double.infinity,
                          height: 52,
                          child: ElevatedButton(
                            onPressed: () => Navigator.pop(context),
                            child: const Text('Voir le menu du jour'),
                          ),
                        ),
                      ],
                    ),
                  )
                else ...[
                  Flexible(
                    child: ListView.separated(
                      shrinkWrap: true,
                      padding: const EdgeInsets.all(18),
                      itemCount: items.length,
                      separatorBuilder: (_, __) => const SizedBox(height: 10),
                      itemBuilder: (_, idx) {
                        final item = items[idx];
                        return Container(
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: c.bg,
                            borderRadius: BorderRadius.circular(20),
                            border: Border.all(color: c.border),
                          ),
                          child: Row(
                            children: [
                              ClipRRect(
                                borderRadius: BorderRadius.circular(13),
                                child: SizedBox(
                                  width: 52,
                                  height: 52,
                                  child: item.dish.hasAdminPhoto
                                      ? IosNetworkImageWithShimmer(
                                          url: item.dish.imageUrl,
                                          fit: BoxFit.cover,
                                          errorBuilder: (_, __, ___) => Container(
                                            color: const Color(0xFF161619),
                                            child: const Icon(Icons.restaurant_rounded, color: Colors.white, size: 22),
                                          ),
                                        )
                                      : Container(
                                          color: const Color(0xFF161619),
                                          child: const Icon(Icons.restaurant_rounded, color: Colors.white, size: 22),
                                        ),
                                ),
                              ),
                              const SizedBox(width: 12),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      item.dish.mealType == 'dejeuner' ? 'Midi' : 'Soir',
                                      style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: AppTheme.primary),
                                    ),
                                    Text(
                                      item.dish.name,
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w700, color: c.fg),
                                    ),
                                    Text(
                                      '${formatFrenchInt(item.quantity * 200)} FCFA',
                                      style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700, color: c.fgSecondary),
                                    ),
                                  ],
                                ),
                              ),
                              Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  _MiniCartBtn(
                                    icon: Icons.remove_rounded,
                                    bg: c.surface,
                                    fg: c.fg,
                                    border: c.border,
                                    onTap: () => widget.canteenService.updateCartQuantity(item.dish.id, item.quantity - 1),
                                  ),
                                  SizedBox(
                                    width: 24,
                                    child: Text(
                                      '${item.quantity}',
                                      textAlign: TextAlign.center,
                                      style: TextStyle(fontSize: 14, fontWeight: FontWeight.w800, color: c.fg),
                                    ),
                                  ),
                                  _MiniCartBtn(
                                    icon: Icons.add_rounded,
                                    bg: AppTheme.primary,
                                    fg: Colors.white,
                                    onTap: () => widget.canteenService.updateCartQuantity(item.dish.id, item.quantity + 1),
                                  ),
                                  IconButton(
                                    onPressed: () => widget.canteenService.removeFromCart(item.dish.id),
                                    icon: Icon(Icons.delete_outline_rounded, size: 18, color: c.fgSecondary),
                                    constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                                    padding: EdgeInsets.zero,
                                  ),
                                ],
                              ),
                            ],
                          ),
                        );
                      },
                    ),
                  ),

                  // Checkout footer
                  Container(
                    padding: const EdgeInsets.fromLTRB(20, 14, 20, 16),
                    decoration: BoxDecoration(
                      color: c.surface,
                      border: Border(top: BorderSide(color: c.border)),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Text('Sous-total ($totalQty tickets)', style: TextStyle(fontSize: 13, color: c.fgSecondary)),
                            Text('${formatFrenchInt(base)} F', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.fg)),
                          ],
                        ),
                        const SizedBox(height: 4),
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Text('Frais passerelle DexPay', style: TextStyle(fontSize: 13, color: c.fgSecondary)),
                            Text('+${formatFrenchInt(fees)} F', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.fg)),
                          ],
                        ),
                        const SizedBox(height: 10),
                        Row(
                          children: ['wave', 'orange', 'mtn', 'moov', 'djamo'].map((m) {
                            final active = _method == m;
                            return Padding(
                              padding: const EdgeInsets.only(right: 8),
                              child: GestureDetector(
                                onTap: () => setState(() => _method = m),
                                child: Container(
                                  padding: const EdgeInsets.all(3),
                                  decoration: BoxDecoration(
                                    borderRadius: BorderRadius.circular(13),
                                    border: Border.all(
                                      color: active ? AppTheme.primary : Colors.transparent,
                                      width: 2,
                                    ),
                                  ),
                                  child: PaymentLogoBadge(brand: m, size: 30),
                                ),
                              ),
                            );
                          }).toList(),
                        ),
                        const SizedBox(height: 10),
                        CloudflareTurnstileWidget(
                          api: widget.ticketService.api,
                          action: 'recharge',
                          resetNonce: _turnstileResetNonce,
                          onTokenChanged: (t) => _turnstileToken = t,
                        ),
                        const SizedBox(height: 10),
                        SizedBox(
                          height: 54,
                          child: ElevatedButton(
                            onPressed: _checkingOut ? null : _checkout,
                            child: _checkingOut
                                ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2))
                                : Text('Payer ${formatFrenchInt(grand)} FCFA'),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ],
            ),
          ),
        );
      },
    );
  }
}

class _MiniCartBtn extends StatelessWidget {
  final IconData icon;
  final Color bg;
  final Color fg;
  final Color? border;
  final VoidCallback onTap;

  const _MiniCartBtn({
    required this.icon,
    required this.bg,
    required this.fg,
    this.border,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return IosBounceTap(
      pressedScale: 0.85,
      child: GestureDetector(
        onTap: onTap,
        child: Container(
          width: 32,
          height: 32,
          decoration: BoxDecoration(
            color: bg,
            borderRadius: BorderRadius.circular(10),
            border: border != null ? Border.all(color: border!) : null,
          ),
          child: Icon(icon, size: 15, color: fg),
        ),
      ),
    );
  }
}
