import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../models/models.dart';
import '../services/push_service.dart';
import '../theme/app_theme.dart';
import 'ios_motion_kit.dart';

Future<void> showNotificationsSheet({
  required BuildContext context,
  required PushService pushService,
  void Function(String url)? onNavigateUrl,
}) async {
  HapticFeedback.lightImpact();
  final c = context.pColors;
  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: c.surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
    ),
    builder: (ctx) => _NotificationsSheetBody(
      pushService: pushService,
      onNavigateUrl: onNavigateUrl,
    ),
  );
}

class _NotificationsSheetBody extends StatefulWidget {
  final PushService pushService;
  final void Function(String url)? onNavigateUrl;

  const _NotificationsSheetBody({
    required this.pushService,
    this.onNavigateUrl,
  });

  @override
  State<_NotificationsSheetBody> createState() => _NotificationsSheetBodyState();
}

class _NotificationsSheetBodyState extends State<_NotificationsSheetBody> {
  late Set<String> _justCheckedIds;

  @override
  void initState() {
    super.initState();
    _justCheckedIds = widget.pushService.notifications
        .where((n) => !n.read)
        .map((n) => n.id)
        .toSet();
    unawaited(widget.pushService.syncInbox(allowBanner: false).then((_) {
      if (!mounted) return;
      final freshUnread = widget.pushService.notifications
          .where((n) => !n.read)
          .map((n) => n.id);
      if (freshUnread.isNotEmpty) {
        setState(() {
          _justCheckedIds.addAll(freshUnread);
        });
      }
      unawaited(widget.pushService.markAllRead());
    }));
    if (_justCheckedIds.isNotEmpty) {
      unawaited(widget.pushService.markAllRead());
    }
  }

  @override
  Widget build(BuildContext context) {
    final maxH = MediaQuery.of(context).size.height * 0.84;
    return AnimatedBuilder(
      animation: widget.pushService,
      builder: (context, _) {
        final c = context.pColors;
        final items = widget.pushService.notifications;
        final isSyncing = widget.pushService.isSyncing;
        final hasPermission = widget.pushService.permissionGranted;

        return SafeArea(
          top: false,
          child: ConstrainedBox(
            constraints: BoxConstraints(maxHeight: maxH),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const SizedBox(height: 10),
                Container(
                  width: 38,
                  height: 4,
                  decoration: BoxDecoration(
                    color: c.fgSecondary.withValues(alpha: 0.3),
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
                // Header
                Padding(
                  padding: const EdgeInsets.fromLTRB(18, 12, 14, 12),
                  child: Row(
                    children: [
                      Container(
                        width: 42,
                        height: 42,
                        decoration: BoxDecoration(
                          color: AppTheme.primary.withValues(alpha: 0.12),
                          borderRadius: BorderRadius.circular(14),
                        ),
                        child: const Icon(
                          Icons.notifications_rounded,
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
                              'Notifications',
                              style: TextStyle(
                                fontSize: 19,
                                fontWeight: FontWeight.w800,
                                color: c.fg,
                              ),
                            ),
                            Text(
                              _justCheckedIds.isNotEmpty
                                  ? '${_justCheckedIds.length} nouvelle${_justCheckedIds.length > 1 ? 's' : ''} · Badge effacé'
                                  : 'Alertes & rappels Resto U CROU',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w500,
                                color: c.fgSecondary,
                              ),
                            ),
                          ],
                        ),
                      ),
                      // Refresh button (44x44 touch target)
                      SizedBox(
                        width: 44,
                        height: 44,
                        child: IconButton(
                          tooltip: 'Actualiser',
                          onPressed: isSyncing
                              ? null
                              : () {
                                  HapticFeedback.lightImpact();
                                  unawaited(
                                    widget.pushService.syncInbox(allowBanner: false).then((_) {
                                      return widget.pushService.markAllRead();
                                    }),
                                  );
                                },
                          icon: isSyncing
                              ? const SizedBox(
                                  width: 18,
                                  height: 18,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: AppTheme.primary,
                                  ),
                                )
                              : Icon(Icons.refresh_rounded, color: c.fg, size: 21),
                        ),
                      ),
                      if (items.isNotEmpty)
                        SizedBox(
                          height: 44,
                          child: TextButton.icon(
                            onPressed: () {
                              HapticFeedback.lightImpact();
                              setState(() => _justCheckedIds.clear());
                              unawaited(widget.pushService.clearAll());
                            },
                            icon: const Icon(
                              Icons.delete_outline_rounded,
                              size: 17,
                              color: AppTheme.danger,
                            ),
                            label: const Text(
                              'Effacer',
                              style: TextStyle(
                                color: AppTheme.danger,
                                fontSize: 13,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                        ),
                      SizedBox(
                        width: 44,
                        height: 44,
                        child: IconButton(
                          tooltip: 'Fermer',
                          onPressed: () => Navigator.pop(context),
                          icon: Icon(Icons.close_rounded, color: c.fg, size: 22),
                        ),
                      ),
                    ],
                  ),
                ),
                Divider(height: 1, color: c.border),
                // Body
                Flexible(
                  child: ListView(
                    shrinkWrap: true,
                    physics: const BouncingScrollPhysics(
                      parent: AlwaysScrollableScrollPhysics(),
                    ),
                    padding: const EdgeInsets.fromLTRB(16, 14, 16, 20),
                    children: [
                      if (!hasPermission) ...[
                        Container(
                          margin: const EdgeInsets.only(bottom: 12),
                          padding: const EdgeInsets.all(14),
                          decoration: BoxDecoration(
                            color: AppTheme.primary.withValues(alpha: 0.08),
                            borderRadius: BorderRadius.circular(18),
                            border: Border.all(
                              color: AppTheme.primary.withValues(alpha: 0.25),
                            ),
                          ),
                          child: Row(
                            children: [
                              const Icon(
                                Icons.notifications_active_rounded,
                                color: AppTheme.primary,
                                size: 22,
                              ),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Text(
                                  'Activez les alertes push pour recevoir les messages du CROU même appli fermée.',
                                  style: TextStyle(
                                    fontSize: 13,
                                    color: c.fg,
                                    fontWeight: FontWeight.w600,
                                    height: 1.35,
                                  ),
                                ),
                              ),
                              const SizedBox(width: 8),
                              FilledButton(
                                style: FilledButton.styleFrom(
                                  backgroundColor: AppTheme.primary,
                                  minimumSize: const Size(44, 44),
                                  padding: const EdgeInsets.symmetric(horizontal: 14),
                                ),
                                onPressed: () {
                                  HapticFeedback.lightImpact();
                                  unawaited(widget.pushService.requestEnableNotifications());
                                },
                                child: const Text(
                                  'Activer',
                                  style: TextStyle(
                                    fontSize: 13,
                                    fontWeight: FontWeight.w800,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                      if (isSyncing && items.isEmpty) ...[
                        const IosCardSkeleton(height: 82, borderRadius: 20),
                        const SizedBox(height: 10),
                        const IosCardSkeleton(height: 82, borderRadius: 20),
                        const SizedBox(height: 10),
                        const IosCardSkeleton(height: 82, borderRadius: 20),
                      ] else if (items.isEmpty)
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: 34, horizontal: 16),
                          child: Column(
                            children: [
                              Container(
                                width: 58,
                                height: 58,
                                decoration: BoxDecoration(
                                  color: c.bg,
                                  borderRadius: BorderRadius.circular(18),
                                  border: Border.all(color: c.border),
                                ),
                                child: const Icon(
                                  Icons.done_all_rounded,
                                  color: AppTheme.primary,
                                  size: 28,
                                ),
                              ),
                              const SizedBox(height: 14),
                              Text(
                                'Tout est à jour',
                                style: TextStyle(
                                  fontSize: 17,
                                  fontWeight: FontWeight.w800,
                                  color: c.fg,
                                ),
                              ),
                              const SizedBox(height: 6),
                              Text(
                                'Aucune notification en attente. Les prochains messages du Resto U s’afficheront ici avec un badge sur l’icône.',
                                textAlign: TextAlign.center,
                                style: TextStyle(
                                  fontSize: 13.5,
                                  color: c.fgSecondary,
                                  height: 1.4,
                                ),
                              ),
                            ],
                          ),
                        )
                      else
                        ...items.map((item) => _buildNotificationCard(c, item)),
                      const SizedBox(height: 8),
                      Container(
                        padding: const EdgeInsets.all(13),
                        decoration: BoxDecoration(
                          color: c.bg,
                          borderRadius: BorderRadius.circular(16),
                          border: Border.all(color: c.border),
                        ),
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            const Icon(
                              Icons.auto_awesome_rounded,
                              color: AppTheme.primary,
                              size: 18,
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Text(
                                "La pastille rouge sur l'icône Programas s'actualise automatiquement à chaque alerte et s'efface dès que tu vérifies ici.",
                                style: TextStyle(
                                  fontSize: 12.5,
                                  color: c.fgSecondary,
                                  height: 1.38,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _buildNotificationCard(ProgramasColors c, AppNotificationItem item) {
    final wasJustNew = _justCheckedIds.contains(item.id);
    final hasLink = item.url.isNotEmpty && item.url != '/';

    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Material(
        color: wasJustNew
            ? AppTheme.primary.withValues(alpha: 0.08)
            : c.bg,
        borderRadius: BorderRadius.circular(18),
        child: InkWell(
          borderRadius: BorderRadius.circular(18),
          onTap: hasLink && widget.onNavigateUrl != null
              ? () {
                  HapticFeedback.lightImpact();
                  Navigator.pop(context);
                  widget.onNavigateUrl!(item.url);
                }
              : null,
          child: Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(18),
              border: Border.all(
                color: wasJustNew
                    ? AppTheme.primary.withValues(alpha: 0.35)
                    : c.border,
              ),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  margin: const EdgeInsets.only(top: 6),
                  width: 8,
                  height: 8,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: wasJustNew
                        ? AppTheme.danger
                        : c.fgTertiary.withValues(alpha: 0.45),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Expanded(
                            child: Wrap(
                              crossAxisAlignment: WrapCrossAlignment.center,
                              spacing: 6,
                              runSpacing: 4,
                              children: [
                                Text(
                                  item.title,
                                  style: TextStyle(
                                    fontSize: 15,
                                    fontWeight: FontWeight.w800,
                                    color: c.fg,
                                    height: 1.25,
                                  ),
                                ),
                                if (wasJustNew)
                                  Container(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 6,
                                      vertical: 2,
                                    ),
                                    decoration: BoxDecoration(
                                      color: AppTheme.danger,
                                      borderRadius: BorderRadius.circular(6),
                                    ),
                                    child: const Text(
                                      'NOUVEAU',
                                      style: TextStyle(
                                        color: Colors.white,
                                        fontSize: 10,
                                        fontWeight: FontWeight.w900,
                                        letterSpacing: 0.4,
                                      ),
                                    ),
                                  ),
                              ],
                            ),
                          ),
                          const SizedBox(width: 8),
                          Text(
                            item.timestampLabel,
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.w600,
                              color: c.fgTertiary,
                            ),
                          ),
                        ],
                      ),
                      if (item.body.isNotEmpty) ...[
                        const SizedBox(height: 5),
                        Text(
                          item.body,
                          style: TextStyle(
                            fontSize: 13.8,
                            color: c.fgSecondary,
                            height: 1.42,
                          ),
                        ),
                      ],
                      if (hasLink) ...[
                        const SizedBox(height: 8),
                        const Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              'Ouvrir dans Programas',
                              style: TextStyle(
                                fontSize: 12.5,
                                fontWeight: FontWeight.w800,
                                color: AppTheme.primary,
                              ),
                            ),
                            SizedBox(width: 4),
                            Icon(
                              Icons.open_in_new_rounded,
                              size: 13.5,
                              color: AppTheme.primary,
                            ),
                          ],
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
