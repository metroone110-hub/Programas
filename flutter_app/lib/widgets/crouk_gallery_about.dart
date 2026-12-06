import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import '../theme/app_theme.dart';

class _CroukPhoto {
  final String url;
  final String fallbackAsset;
  final String title;
  final String description;

  const _CroukPhoto({
    required this.url,
    required this.fallbackAsset,
    required this.title,
    required this.description,
  });
}

const _croukPhotos = [
  _CroukPhoto(
    url: 'https://www.croukorhogo.edu.ci/assets/images/restau/imagerestau3.jpg',
    fallbackAsset: 'assets/images/crouk_2.jpg',
    title: 'Salle de Restauration Universitaire',
    description: "Espace repas aménagé pour les étudiants de l'UPGC",
  ),
  _CroukPhoto(
    url: 'https://www.croukorhogo.edu.ci/assets/images/restau/img_3938-1-1024x683.jpg',
    fallbackAsset: 'assets/images/crouk_1.jpg',
    title: 'Guichet de Distribution & Service',
    description: 'Comptoirs de service chaud et contrôle des tickets',
  ),
  _CroukPhoto(
    url: 'https://www.croukorhogo.edu.ci/assets/images/restau/img_3955-1024x683.jpg',
    fallbackAsset: 'assets/images/crouk_3.jpg',
    title: "Vue d'Ensemble du Réfectoire",
    description: 'Réfectoire principal du Campus 1 · UPGC Korhogo',
  ),
];

/// Home `À propos de Programas Upgc` public card + footer matching `App.tsx` lines 1846-1936
class HomeAboutProgramasSection extends StatelessWidget {
  final VoidCallback onOpenMenu;

  const HomeAboutProgramasSection({super.key, required this.onOpenMenu});

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        IosCard(
          radius: 26,
          padding: EdgeInsets.zero,
          child: ClipRRect(
            borderRadius: BorderRadius.circular(26),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                SizedBox(
                  height: 176,
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      Image.network(
                        'https://lh3.googleusercontent.com/gps-cs-s/ANWiy9REdr6Ay4t_b82cXx6mq_wKi4hb0EYo1zlg6EJpXIDL2-qqFN5Chpwjl2QFew0kjGMvDz3MAXPbV6pQG676w5dTNWMUSMwWfXR9ncHHnGMDwoTcHgmRkcMlFgX2TmhPSMmCanhF=w186-h133-n-k-no-nu',
                        fit: BoxFit.cover,
                        errorBuilder: (_, __, ___) => Image.asset('assets/images/upgc_facade.jpg', fit: BoxFit.cover),
                      ),
                      Container(
                        decoration: const BoxDecoration(
                          gradient: LinearGradient(
                            begin: Alignment.bottomCenter,
                            end: Alignment.topCenter,
                            colors: [Color(0xCC000000), Color(0x40000000), Colors.transparent],
                          ),
                        ),
                      ),
                      const Positioned(
                        bottom: 16,
                        left: 18,
                        right: 18,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'CROU Korhogo · Université Peleforo Gon Coulibaly',
                              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: Color(0xCCFFFFFF)),
                            ),
                            SizedBox(height: 2),
                            Text(
                              'À propos de Programas Upgc',
                              style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: Colors.white),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),

                Padding(
                  padding: const EdgeInsets.all(20),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Text(
                        'Programas Upgc permet aux étudiants de l’Université Peleforo Gon Coulibaly de consulter librement les menus du jour du CROU Korhogo, d’acheter leurs tickets repas subventionnés à 200 FCFA, de présenter un QR code sécurisé au tourniquet et d’offrir des tickets à d’autres étudiants.',
                        style: TextStyle(fontSize: 14, color: c.fgSecondary, height: 1.48),
                      ),
                      const SizedBox(height: 16),
                      Divider(height: 1, color: c.border),
                      const SizedBox(height: 14),
                      const _InfoPoint(
                        title: 'Menu libre d’accès',
                        body: 'Plats du Midi (11h30–14h30) et du Soir (18h30–21h00) consultables à tout moment.',
                      ),
                      const SizedBox(height: 10),
                      const _InfoPoint(
                        title: 'Pass QR 200 FCFA',
                        body: 'Tickets uniques délivrés après confirmation Wave, Orange, MTN, Moov ou Djamo.',
                      ),
                      const SizedBox(height: 10),
                      const _InfoPoint(
                        title: 'Données protégées',
                        body: 'Votre connexion (E-mail ou Matricule) sert uniquement à sauvegarder vos tickets repas.',
                      ),
                      const SizedBox(height: 16),

                      SizedBox(
                        height: 46,
                        child: OutlinedButton.icon(
                          onPressed: onOpenMenu,
                          icon: const Icon(Icons.restaurant_rounded, size: 17, color: AppTheme.primary),
                          label: Text(
                            'Consulter le menu du jour',
                            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.fg),
                          ),
                          style: OutlinedButton.styleFrom(
                            side: BorderSide(color: c.border),
                            backgroundColor: c.bg,
                            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                          ),
                        ),
                      ),
                      const SizedBox(height: 10),
                      GestureDetector(
                        onTap: () => launchUrl(Uri.parse('mailto:metroone110@gmail.com')),
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            const Icon(Icons.mail_outline_rounded, size: 16, color: AppTheme.primary),
                            const SizedBox(width: 6),
                            Text(
                              'metroone110@gmail.com',
                              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.fgSecondary),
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
        ),

        const SizedBox(height: 14),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 6),
          child: Column(
            children: [
              Text(
                '© ${DateTime.now().year} Programas Upgc · CROU Korhogo (UPGC)',
                style: TextStyle(fontSize: 12, color: c.fgSecondary),
              ),
              const SizedBox(height: 4),
              Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  GestureDetector(
                    onTap: () => launchUrl(Uri.parse('https://programas-upgc.metroone110.workers.dev/privacy'), mode: LaunchMode.externalApplication),
                    child: const Text(
                      'Règles de confidentialité',
                      style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: AppTheme.primary),
                    ),
                  ),
                  Text(' · ', style: TextStyle(fontSize: 12, color: c.fgSecondary)),
                  GestureDetector(
                    onTap: () => launchUrl(Uri.parse('https://programas-upgc.metroone110.workers.dev/terms'), mode: LaunchMode.externalApplication),
                    child: const Text(
                      'Conditions d’utilisation',
                      style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: AppTheme.primary),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class _InfoPoint extends StatelessWidget {
  final String title;
  final String body;
  const _InfoPoint({required this.title, required this.body});

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(title, style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w700, color: c.fg)),
        const SizedBox(height: 2),
        Text(body, style: TextStyle(fontSize: 12.5, color: c.fgSecondary, height: 1.35)),
      ],
    );
  }
}

/// Official CROU-K 3-photo gallery + lightbox + 4 stats matching `CroukOfficialGalleryAndAbout.tsx`
class CroukOfficialGalleryAndAbout extends StatelessWidget {
  const CroukOfficialGalleryAndAbout({super.key});

  void _openLightbox(BuildContext context, _CroukPhoto photo) {
    HapticFeedback.lightImpact();
    showDialog(
      context: context,
      barrierColor: Colors.black.withValues(alpha: 0.9),
      builder: (ctx) => Dialog(
        backgroundColor: const Color(0xFF18181B),
        insetPadding: const EdgeInsets.all(16),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(28),
          side: BorderSide(color: Colors.white.withValues(alpha: 0.15)),
        ),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(28),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Stack(
                children: [
                  Image.network(
                    photo.url,
                    fit: BoxFit.contain,
                    errorBuilder: (_, __, ___) => Image.asset(photo.fallbackAsset, fit: BoxFit.contain),
                  ),
                  Positioned(
                    top: 12,
                    right: 12,
                    child: IconButton(
                      onPressed: () => Navigator.pop(ctx),
                      style: IconButton.styleFrom(backgroundColor: Colors.black.withValues(alpha: 0.7)),
                      icon: const Icon(Icons.close_rounded, color: Colors.white),
                    ),
                  ),
                ],
              ),
              Padding(
                padding: const EdgeInsets.all(18),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(photo.title, style: const TextStyle(color: Colors.white, fontSize: 17, fontWeight: FontWeight.w800)),
                    const SizedBox(height: 4),
                    Text(photo.description, style: const TextStyle(color: Color(0xFFD4D4D8), fontSize: 13.5)),
                  ],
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
    final stats = const [
      (label: 'Capacité', val: '480', sub: 'places assises', icon: Icons.people_outline_rounded),
      (label: 'Par Jour', val: '2 000', sub: 'plats servis', icon: Icons.restaurant_rounded),
      (label: 'Par Mois', val: '60 000', sub: 'plats servis', icon: Icons.calendar_today_rounded),
      (label: 'Par An', val: '540 000', sub: 'plats servis', icon: Icons.trending_up_rounded),
    ];

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 2),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Restaurant Universitaire CROU-K',
                style: TextStyle(fontSize: 19, fontWeight: FontWeight.w800, color: c.fg),
              ),
              Text(
                'Installations officielles du Campus UPGC',
                style: TextStyle(fontSize: 13.5, color: c.fgSecondary),
              ),
            ],
          ),
        ),
        const SizedBox(height: 12),

        for (final photo in _croukPhotos)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: GestureDetector(
              onTap: () => _openLightbox(context, photo),
              child: Container(
                height: 190,
                decoration: BoxDecoration(
                  color: const Color(0xFF18181B),
                  borderRadius: BorderRadius.circular(24),
                  border: Border.all(color: c.border),
                ),
                clipBehavior: Clip.antiAlias,
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    Image.network(
                      photo.url,
                      fit: BoxFit.cover,
                      errorBuilder: (_, __, ___) => Image.asset(photo.fallbackAsset, fit: BoxFit.cover),
                    ),
                    Container(
                      decoration: const BoxDecoration(
                        gradient: LinearGradient(
                          begin: Alignment.bottomCenter,
                          end: Alignment.topCenter,
                          colors: [Color(0xD9000000), Color(0x33000000), Colors.transparent],
                        ),
                      ),
                    ),
                    Positioned(
                      top: 12,
                      right: 12,
                      child: Container(
                        width: 32,
                        height: 32,
                        decoration: BoxDecoration(
                          color: Colors.white.withValues(alpha: 0.22),
                          shape: BoxShape.circle,
                        ),
                        child: const Icon(Icons.open_in_full_rounded, color: Colors.white, size: 15),
                      ),
                    ),
                    Positioned(
                      bottom: 14,
                      left: 16,
                      right: 16,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            photo.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(color: Colors.white, fontSize: 15, fontWeight: FontWeight.w700),
                          ),
                          Text(
                            photo.description,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(color: Color(0xBFFFFFFF), fontSize: 12),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),

        // Campus UPGC Key Facts Card
        IosCard(
          padding: const EdgeInsets.all(20),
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
                    child: const Icon(Icons.school_rounded, color: AppTheme.primary, size: 22),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Université Peleforo Gbon Coulibaly',
                          style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800, color: c.fg, height: 1.15),
                        ),
                        const SizedBox(height: 2),
                        Row(
                          children: [
                            const Icon(Icons.verified_user_outlined, size: 13.5, color: Color(0xFF10B981)),
                            const SizedBox(width: 4),
                            Text('CROU Korhogo Officiel', style: TextStyle(fontSize: 12.5, color: c.fgSecondary)),
                          ],
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 14),
                child: Divider(height: 1, color: c.border),
              ),
              Text(
                '« La création du CROU-K en 2012, consécutive à l’érection de l’URES en université de plein exercice et la prise officielle de fonction de son premier directeur Général M. Mamadou SORO dit Koulibaly en 2014 va mettre fin à cet état de fait. »',
                style: TextStyle(fontSize: 14, color: c.fgSecondary, height: 1.48),
              ),
              const SizedBox(height: 16),
              GridView.count(
                crossAxisCount: 2,
                crossAxisSpacing: 10,
                mainAxisSpacing: 10,
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                childAspectRatio: 1.5,
                children: stats.map((st) {
                  return Container(
                    padding: const EdgeInsets.all(13),
                    decoration: BoxDecoration(
                      color: c.bg,
                      borderRadius: BorderRadius.circular(18),
                      border: Border.all(color: c.border),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Text(st.label, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.fgSecondary)),
                            Icon(st.icon, size: 14, color: AppTheme.primary),
                          ],
                        ),
                        Text(st.val, style: TextStyle(fontSize: 21, fontWeight: FontWeight.w800, color: c.fg)),
                        Text(st.sub, style: TextStyle(fontSize: 11.5, color: c.fgSecondary)),
                      ],
                    ),
                  );
                }).toList(),
              ),
            ],
          ),
        ),
      ],
    );
  }
}
