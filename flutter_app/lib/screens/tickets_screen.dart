import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../services/auth_service.dart';
import '../services/ticket_service.dart';
import '../theme/app_theme.dart';
import '../widgets/ticket_widgets.dart';

/// Exact replica of `TicketsView.tsx`
class TicketsScreen extends StatefulWidget {
  final AuthService authService;
  final TicketService ticketService;

  const TicketsScreen({
    super.key,
    required this.authService,
    required this.ticketService,
  });

  @override
  State<TicketsScreen> createState() => _TicketsScreenState();
}

class _TicketsScreenState extends State<TicketsScreen> {
  int _filterIndex = 0; // 0 = Valides, 1 = Historique, 2 = Tous
  bool _syncing = false;

  Future<void> _sync() async {
    HapticFeedback.lightImpact();
    setState(() => _syncing = true);
    await widget.authService.syncProfile();
    if (mounted) setState(() => _syncing = false);
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final validTickets = widget.ticketService.validTickets;
    final usedTickets = widget.ticketService.usedTickets;
    final allTickets = widget.ticketService.tickets;

    final displayed = switch (_filterIndex) {
      0 => validTickets,
      1 => usedTickets,
      _ => allTickets,
    };

    return RefreshIndicator(
      color: AppTheme.primary,
      onRefresh: () => widget.authService.syncProfile(),
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 110),
        children: [
          // Header Row matching TicketsView.tsx
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Mes tickets',
                      style: TextStyle(
                        fontSize: 32,
                        fontWeight: FontWeight.w800,
                        letterSpacing: -0.9,
                        height: 1.06,
                        color: c.fg,
                      ),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      '${validTickets.length} ticket${validTickets.length > 1 ? 's' : ''} valide${validTickets.length > 1 ? 's' : ''} · 200 FCFA',
                      style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: c.fgSecondary),
                    ),
                  ],
                ),
              ),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Material(
                    color: c.surface,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(18),
                      side: BorderSide(color: c.border),
                    ),
                    child: InkWell(
                      borderRadius: BorderRadius.circular(18),
                      onTap: () {
                        HapticFeedback.lightImpact();
                        showReceiptsBottomSheet(context: context, ticketService: widget.ticketService);
                      },
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 9),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const Icon(Icons.receipt_long_rounded, size: 15, color: AppTheme.primary),
                            const SizedBox(width: 5),
                            Text('Reçus', style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700, color: c.fg)),
                          ],
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(width: 6),
                  Material(
                    color: c.surface,
                    shape: CircleBorder(side: BorderSide(color: c.border)),
                    child: InkWell(
                      customBorder: const CircleBorder(),
                      onTap: _syncing ? null : _sync,
                      child: SizedBox(
                        width: 36,
                        height: 36,
                        child: _syncing
                            ? const Padding(
                                padding: EdgeInsets.all(9),
                                child: CircularProgressIndicator(strokeWidth: 2, color: AppTheme.primary),
                              )
                            : Icon(Icons.sync_rounded, size: 17, color: c.fg),
                      ),
                    ),
                  ),
                  if (validTickets.isNotEmpty) ...[
                    const SizedBox(width: 6),
                    Material(
                      color: AppTheme.primary,
                      borderRadius: BorderRadius.circular(18),
                      child: InkWell(
                        borderRadius: BorderRadius.circular(18),
                        onTap: () {
                          HapticFeedback.lightImpact();
                          showTransferTicketDialog(context: context, ticketService: widget.ticketService);
                        },
                        child: const Padding(
                          padding: EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(Icons.send_rounded, size: 14, color: Colors.white),
                              SizedBox(width: 5),
                              Text('Offrir', style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700, color: Colors.white)),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ],
                ],
              ),
            ],
          ),

          const SizedBox(height: 14),

          // 3-Segment Orange Pill Filter: Valides (n) | Historique (n) | Tous (n)
          Container(
            padding: const EdgeInsets.all(5),
            decoration: BoxDecoration(
              color: c.surface,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: c.border),
            ),
            child: Row(
              children: [
                _FilterTabBtn(
                  label: 'Valides (${validTickets.length})',
                  active: _filterIndex == 0,
                  onTap: () => setState(() => _filterIndex = 0),
                ),
                _FilterTabBtn(
                  label: 'Historique (${usedTickets.length})',
                  active: _filterIndex == 1,
                  onTap: () => setState(() => _filterIndex = 1),
                ),
                _FilterTabBtn(
                  label: 'Tous (${allTickets.length})',
                  active: _filterIndex == 2,
                  onTap: () => setState(() => _filterIndex = 2),
                ),
              ],
            ),
          ),

          const SizedBox(height: 16),

          if (displayed.isEmpty)
            IosCard(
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
                    child: const Icon(Icons.confirmation_number_outlined, color: AppTheme.primary, size: 28),
                  ),
                  const SizedBox(height: 14),
                  Text(
                    _filterIndex == 0
                        ? 'Aucun ticket actif'
                        : _filterIndex == 1
                            ? 'Aucun ticket consommé'
                            : 'Aucun ticket enregistré',
                    style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800, color: c.fg),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    _filterIndex == 0
                        ? 'Commandez vos tickets repas subventionnés à 200 FCFA depuis l’Accueil ou le Menu.'
                        : 'Vos passages validés aux tourniquets du réfectoire apparaîtront ici.',
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 13.5, color: c.fgSecondary, height: 1.4),
                  ),
                ],
              ),
            )
          else
            for (final ticket in displayed)
              Padding(
                padding: const EdgeInsets.only(bottom: 14),
                child: IvoryVoucherCard(
                  ticket: ticket,
                  canvasBg: c.bg,
                  onOpen: () => showTicketVisualModal(
                    context: context,
                    ticket: ticket,
                    ticketService: widget.ticketService,
                    authService: widget.authService,
                    onOpenTransfer: ticket.isValid
                        ? () => showTransferTicketDialog(
                              context: context,
                              ticketService: widget.ticketService,
                              initialTicket: ticket,
                            )
                        : null,
                  ),
                  onTransfer: ticket.isValid
                      ? () => showTransferTicketDialog(
                            context: context,
                            ticketService: widget.ticketService,
                            initialTicket: ticket,
                          )
                      : null,
                ),
              ),
        ],
      ),
    );
  }
}

class _FilterTabBtn extends StatelessWidget {
  final String label;
  final bool active;
  final VoidCallback onTap;

  const _FilterTabBtn({required this.label, required this.active, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return Expanded(
      child: GestureDetector(
        onTap: () {
          HapticFeedback.selectionClick();
          onTap();
        },
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 200),
          height: 40,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: active ? AppTheme.primary : Colors.transparent,
            borderRadius: BorderRadius.circular(13),
          ),
          child: Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontSize: 12.5,
              fontWeight: FontWeight.w700,
              color: active ? Colors.white : c.fgSecondary,
            ),
          ),
        ),
      ),
    );
  }
}
