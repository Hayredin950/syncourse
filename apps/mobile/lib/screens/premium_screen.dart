import 'dart:async';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../models.dart';
import '../theme.dart';
import '../widgets/ui.dart';

/// Premium, with the real checkout attached.
///
/// The screen mirrors `apps/web/src/app/premium/page.tsx`: a hero, one payment
/// rail, fixed-duration plan rows you *select*, a summary panel with the actual
/// purchase button, the honest "what the pass includes" list, gift redemption
/// and the legal footer. Tapping a row used to start checkout immediately,
/// which made the tiers feel like links instead of prices.

/// A short, unambiguous date ("20 Dec 2026") without pulling in `intl`.
String _fmtDate(DateTime? d) {
  if (d == null) return '—';
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  final local = d.toLocal();
  return '${local.day} ${months[local.month - 1]} ${local.year}';
}

String _etb(num value) {
  final whole = value == value.roundToDouble()
      ? value.toStringAsFixed(0)
      : value.toStringAsFixed(2);
  final parts = whole.split('.');
  final digits = parts[0];
  final buf = StringBuffer();
  for (var i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 == 0) buf.write(',');
    buf.write(digits[i]);
  }
  return parts.length > 1 ? '${buf.toString()}.${parts[1]}' : buf.toString();
}

class PremiumScreen extends StatefulWidget {
  const PremiumScreen({super.key});

  @override
  State<PremiumScreen> createState() => _PremiumScreenState();
}

class _PremiumScreenState extends State<PremiumScreen> {
  String? _busy;

  /// Prices come from `/payments/plans`; nothing on this screen is baked in.
  List<Plan>? _plans;
  bool _failed = false;

  /// What each plan costs *this* reader. Null while signed out or unreachable.
  PlanStatus? _status;

  /// The gateway's feature flag and receiving accounts.
  Map<String, dynamic>? _tikur;
  bool _tikurLoaded = false;

  bool _signedIn = false;
  bool _checkingAuth = true;

  /// The row the reader picked. Checkout starts from the summary panel.
  String _selected = '';

  /// Hero collage — the same trending course covers the web blurs behind it.
  List<String> _heroImages = const [];

  final _giftController = TextEditingController();
  bool _redeeming = false;

  bool get _paymentsEnabled => _tikur?['enabled'] != false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _giftController.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _failed = false;
      _plans = null;
      _checkingAuth = true;
    });
    final token = await Api.loadToken();
    if (token == null) {
      if (!mounted) return;
      setState(() {
        _signedIn = false;
        _checkingAuth = false;
      });
      // The config is public on purpose; the checkout page needs to know
      // whether the rail exists before asking anyone to sign in.
      await _loadTikur();
      return;
    }
    setState(() => _signedIn = true);
    try {
      final plans = await Api.plans();
      // The status is a convenience, never a blocker: if it fails the reader
      // still sees the list price and the server still refuses a bad purchase.
      final status = await Api.planStatus();
      Map<String, dynamic>? tikur;
      try {
        tikur = Map<String, dynamic>.from(
            await Api.get('/payments/tikur/config') as Map);
      } catch (_) {
        /* The session usually carries its own rails. */
      }
      List<String> hero = const [];
      try {
        final home = await Api.get('/home');
        final trending = (home as Map)['trending'] as List? ?? const [];
        hero = trending
            .map((c) => (c as Map)['thumbnailUrl'] ?? c['coverUrl'])
            .whereType<String>()
            .where((u) => u.isNotEmpty)
            .take(6)
            .toList();
      } catch (_) {
        /* Decoration only. */
      }
      if (!mounted) return;
      setState(() {
        _plans = plans;
        _status = status;
        _tikur = tikur;
        _tikurLoaded = true;
        _heroImages = hero;
        _checkingAuth = false;
        final ids = plans.map((p) => p.id).toSet();
        _selected = ids.contains(_selected)
            ? _selected
            : (plans.any((p) => p.id == '6m')
                ? '6m'
                : (plans.isNotEmpty ? plans.first.id : ''));
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _failed = true;
          _checkingAuth = false;
        });
      }
    }
  }

  Future<void> _loadTikur() async {
    try {
      final tikur = Map<String, dynamic>.from(
          await Api.get('/payments/tikur/config') as Map);
      if (mounted) {
        setState(() {
          _tikur = tikur;
          _tikurLoaded = true;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _tikurLoaded = true);
    }
  }

  Future<void> _redeem() async {
    final code = _giftController.text.trim().toUpperCase();
    if (code.length < 3) return;
    final token = await Api.loadToken();
    if (token == null) {
      if (mounted) _signIn();
      return;
    }
    setState(() => _redeeming = true);
    try {
      final r = await Api.redeem(code);
      _giftController.clear();
      _say(r['already'] == true
          ? 'That code is already on this account'
          : 'Gift code applied — Premium extended');
      // The pass changed; reload plans and the active quote.
      await _load();
    } on ApiException catch (e) {
      _say(e.message);
    } catch (_) {
      _say('Could not redeem that code. Check your connection and try again.');
    } finally {
      if (mounted) setState(() => _redeeming = false);
    }
  }

  Future<void> _signIn() async {
    await Navigator.pushNamed(context, '/auth');
    if (mounted) await _load();
  }

  Plan? get _current {
    final plans = _plans;
    if (plans == null || plans.isEmpty) return null;
    for (final p in plans) {
      if (p.id == _selected) return p;
    }
    return plans.first;
  }

  Future<void> _start(Plan plan) async {
    final quote = _status?.quoteFor(plan.id);
    if (quote != null && quote.blocked) return;
    final token = await Api.loadToken();
    if (token == null) {
      await _signIn();
      return;
    }
    setState(() => _busy = plan.id);
    try {
      final data =
          await Api.post('/payments/tikur/checkout', {'planId': plan.id});
      if (!mounted) return;
      final session = Map<String, dynamic>.from(data as Map);
      // The web redirects to `redirectUrl` when the gateway supplies one; the
      // hosted page is where the receipt is submitted.
      final redirect = session['redirectUrl'];
      if (redirect is String && redirect.isNotEmpty) {
        final uri = Uri.tryParse(redirect);
        if (uri != null) {
          await launchUrl(uri, mode: LaunchMode.externalApplication);
        }
      }
      if (!mounted) return;
      await showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        backgroundColor: AppColors.surface,
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
        ),
        builder: (_) => _PaySheet(
          session: session,
          config: _tikur,
          onPaid: () {
            if (mounted) _load();
          },
        ),
      );
      // A verified payment changes what is for sale, so re-ask rather than
      // leaving the old price list on screen.
      if (mounted) await _load();
    } on ApiException catch (e) {
      _say(e.message);
    } catch (_) {
      _say(
          'Could not reach the payment service. Check your connection and try again.');
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  void _say(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  @override
  Widget build(BuildContext context) {
    final plans = _plans ?? const <Plan>[];
    final current = _current;
    final quote = current == null ? null : _status?.quoteFor(current.id);
    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 40),
          children: [
            SyncourseHeader(
              title: 'Premium',
              showBack: Navigator.canPop(context),
            ),
            _hero(),
            const SizedBox(height: 26),
            const Text('Choose a fixed-duration plan',
                style: TextStyle(
                    fontSize: 19,
                    fontWeight: FontWeight.w800,
                    letterSpacing: -0.4)),
            const SizedBox(height: 2),
            const Text('Fixed passes do not auto-renew',
                style: TextStyle(fontSize: 10, color: AppColors.dim)),
            const SizedBox(height: 6),
            const Text(
              'Pay from CBE, Telebirr or M-Pesa. One secure checkout, verified against the bank ledger.',
              style: TextStyle(fontSize: 12, height: 1.6, color: AppColors.dim),
            ),
            const SizedBox(height: 16),
            if (_checkingAuth)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 32),
                child: Center(child: CircularProgressIndicator(strokeWidth: 2)),
              )
            else if (!_signedIn)
              _signInPanel()
            else ...[
              if (_status?.active != null) ...[
                Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: AppColors.surface,
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(color: AppColors.accent, width: 1.2),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Your ${_status!.active!.planName} pass is active',
                          style: const TextStyle(
                              fontSize: 14, fontWeight: FontWeight.w800)),
                      const SizedBox(height: 4),
                      Text(
                        'Ends ${_fmtDate(_status!.active!.expiresAt)}. A longer plan can '
                        'start now — the unused part of this pass is credited, so you '
                        'pay only the difference.',
                        style: const TextStyle(
                            fontSize: 12.5,
                            color: AppColors.muted,
                            height: 1.5),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 14),
              ],
              if (_paymentsEnabled) _methodCard(),
              if (_tikurLoaded && !_paymentsEnabled)
                _unavailablePanel()
              else ...[
                const SizedBox(height: 14),
                if (_failed)
                  Column(
                    children: [
                      const Text(
                        "We couldn't load the plans. Prices come from our servers and that request failed. Nothing was charged — try again.",
                        textAlign: TextAlign.center,
                        style: TextStyle(
                            fontSize: 13, color: AppColors.muted, height: 1.5),
                      ),
                      const SizedBox(height: 12),
                      OutlinedButton(
                          onPressed: _load, child: const Text('Retry')),
                    ],
                  )
                else if (_plans == null)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 28),
                    child: Center(
                        child: CircularProgressIndicator(strokeWidth: 2)),
                  )
                else ...[
                  for (final plan in plans)
                    _PlanRow(
                      plan: plan,
                      quote: _status?.quoteFor(plan.id),
                      activeUntil: _status?.active?.expiresAt,
                      selected: current?.id == plan.id,
                      onTap: _busy == null
                          ? () => setState(() => _selected = plan.id)
                          : null,
                    ),
                  if (current != null)
                    _SummaryPanel(
                      plan: current,
                      quote: quote,
                      methodLabel:
                          _paymentsEnabled ? 'CBE · Telebirr · M-Pesa' : '—',
                      canBuy: _paymentsEnabled && quote?.blocked != true,
                      busy: _busy == current.id,
                      onBuy: () => _start(current),
                      onSupport: () => Navigator.pushNamed(context, '/support'),
                    ),
                ],
              ],
            ],
            const SizedBox(height: 28),
            const Text('What your pass actually includes',
                style: TextStyle(
                    fontSize: 19,
                    fontWeight: FontWeight.w800,
                    letterSpacing: -0.4)),
            const SizedBox(height: 12),
            const _ActivityCard(
              icon: Icons.wifi_off,
              title: 'Offline library',
              body:
                  'App-hosted lessons saved in the mobile app; files stop working when the pass ends.',
            ),
            const _ActivityCard(
              icon: Icons.workspace_premium_outlined,
              title: 'Certificates',
              body:
                  'Issue one per finished course, with a public verification page.',
            ),
            const _ActivityCard(
              icon: Icons.bolt,
              title: 'Early access & AI',
              body:
                  'New lesson drops a week early, and a larger daily assistant allowance.',
            ),
            const SizedBox(height: 4),
            const Text(
              'Premium also removes every upgrade prompt and locked badge from your own view — no interruptions once the pass is active. Learning, progress tracking and your library stay free either way.',
              style: TextStyle(
                  fontSize: 12.5, height: 1.6, color: AppColors.muted),
            ),
            const SizedBox(height: 26),
            const Text('Have a gift code?',
                style: TextStyle(
                    fontSize: 19,
                    fontWeight: FontWeight.w800,
                    letterSpacing: -0.4)),
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                  color: AppColors.surface,
                  borderRadius: BorderRadius.circular(14)),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'A code from a friend or a promotion extends Premium on this account. Codes are single-use per account and expire on the date shown by whoever issued them.',
                    style: TextStyle(
                        fontSize: 12, color: AppColors.muted, height: 1.5),
                  ),
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      Expanded(
                        child: TextField(
                          controller: _giftController,
                          textCapitalization: TextCapitalization.characters,
                          onChanged: (v) {
                            final upper = v.toUpperCase();
                            if (upper != v) {
                              _giftController.value = TextEditingValue(
                                text: upper,
                                selection: TextSelection.collapsed(
                                    offset: upper.length),
                              );
                            }
                            setState(() {});
                          },
                          decoration: const InputDecoration(
                              hintText: 'SYN-XXXXXXXX', isDense: true),
                        ),
                      ),
                      const SizedBox(width: 8),
                      FilledButton.icon(
                        onPressed:
                            _redeeming || _giftController.text.trim().length < 3
                                ? null
                                : _redeem,
                        icon: const Icon(Icons.card_giftcard, size: 15),
                        label: Text(_redeeming ? 'Checking…' : 'Redeem'),
                      ),
                    ],
                  ),
                ],
              ),
            ),
            const SizedBox(height: 24),
            Wrap(
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                const Text('By subscribing you agree to Syncourse ',
                    style: TextStyle(fontSize: 11, color: AppColors.muted)),
                _legal('Terms', '/legal/terms'),
                const Text(', ',
                    style: TextStyle(fontSize: 11, color: AppColors.muted)),
                _legal('Privacy', '/legal/privacy'),
                const Text(', and ',
                    style: TextStyle(fontSize: 11, color: AppColors.muted)),
                _legal('Refund Policy', '/legal/refund'),
                const Text('.',
                    style: TextStyle(fontSize: 11, color: AppColors.muted)),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _legal(String label, String route) => GestureDetector(
        onTap: () => Navigator.pushNamed(context, route),
        child: Text(label,
            style: const TextStyle(
                fontSize: 11,
                color: AppColors.ink3,
                decoration: TextDecoration.underline)),
      );

  Widget _hero() {
    return ClipRRect(
      borderRadius: BorderRadius.circular(18),
      child: SizedBox(
        height: 250,
        child: Stack(
          fit: StackFit.expand,
          children: [
            const DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                  colors: [Color(0xFF2A1E12), Color(0xFF120E0A)],
                ),
              ),
            ),
            if (_heroImages.isNotEmpty)
              Opacity(
                opacity: .28,
                child: ImageFiltered(
                  imageFilter: ui.ImageFilter.blur(sigmaX: 9, sigmaY: 9),
                  child: GridView.count(
                    crossAxisCount: 3,
                    physics: const NeverScrollableScrollPhysics(),
                    children: [
                      for (final url in _heroImages)
                        Image.network(url, fit: BoxFit.cover),
                    ],
                  ),
                ),
              ),
            Positioned.fill(
              child: DecoratedBox(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [
                      Colors.black.withValues(alpha: .12),
                      Colors.black.withValues(alpha: .72),
                    ],
                  ),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.all(18),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  const Text('SYNCOURSE PREMIUM',
                      style: TextStyle(
                          fontSize: 9.5,
                          fontWeight: FontWeight.w800,
                          letterSpacing: 1.2,
                          color: AppColors.accent)),
                  const SizedBox(height: 5),
                  const Text('Every lesson.\nNo friction.',
                      style: TextStyle(
                          fontSize: 30,
                          height: 1.06,
                          fontWeight: FontWeight.w900,
                          letterSpacing: -1,
                          color: AppColors.text)),
                  const SizedBox(height: 7),
                  const Text(
                    'Open every premium course and resource, download the lesson files, and get course deliveries in Telegram. One fixed pass — it never auto-renews.',
                    style: TextStyle(
                        fontSize: 12, height: 1.5, color: AppColors.ink3),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _methodCard() {
    return Container(
      padding: const EdgeInsets.all(13),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(13),
        border: Border.all(color: AppColors.accent.withValues(alpha: .65)),
      ),
      child: Row(
        children: [
          Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(
              color: AppColors.accentSoft,
              borderRadius: BorderRadius.circular(10),
            ),
            child: const Icon(Icons.verified_user_outlined,
                size: 18, color: AppColors.accent),
          ),
          const SizedBox(width: 11),
          const Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('CBE · Telebirr · M-Pesa',
                    style:
                        TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                SizedBox(height: 2),
                Text('Secure checkout, verified automatically in seconds',
                    style: TextStyle(fontSize: 10.5, color: AppColors.dim)),
              ],
            ),
          ),
          Container(
            width: 20,
            height: 20,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: AppColors.accent,
            ),
            child: const Icon(Icons.check, size: 13, color: Colors.black),
          ),
        ],
      ),
    );
  }

  Widget _signInPanel() {
    return Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('Sign in to see your price',
              style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
          const SizedBox(height: 5),
          const Text(
            'Premium is tied to your account, so the plans and any credit for an active pass need you signed in.',
            style: TextStyle(fontSize: 12.5, height: 1.5, color: AppColors.dim),
          ),
          const SizedBox(height: 12),
          FilledButton(
            onPressed: _signIn,
            child: const Text('Sign in'),
          ),
        ],
      ),
    );
  }

  Widget _unavailablePanel() {
    return Container(
      margin: const EdgeInsets.only(top: 12),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('Payments are briefly unavailable',
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
          const SizedBox(height: 5),
          const Text(
            'Nothing is broken on your side and nothing was charged. Please try again shortly, or contact support and we will unlock Premium manually.',
            style: TextStyle(fontSize: 12.5, height: 1.5, color: AppColors.dim),
          ),
          const SizedBox(height: 10),
          OutlinedButton(
            onPressed: () => Navigator.pushNamed(context, '/support'),
            child: const Text('Contact support'),
          ),
        ],
      ),
    );
  }
}

class _ActivityCard extends StatelessWidget {
  const _ActivityCard({
    required this.icon,
    required this.title,
    required this.body,
  });
  final IconData icon;
  final String title;
  final String body;

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 17, color: AppColors.accent),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title,
                    style: const TextStyle(
                        fontSize: 13, fontWeight: FontWeight.w700)),
                const SizedBox(height: 2),
                Text(body,
                    style: const TextStyle(
                        fontSize: 11.5, height: 1.45, color: AppColors.dim)),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// A selectable plan row, exactly as the web renders it: radio, name (never
/// rewritten from its duration), badges, subtitle and price.
class _PlanRow extends StatelessWidget {
  const _PlanRow({
    required this.plan,
    required this.quote,
    required this.activeUntil,
    required this.selected,
    required this.onTap,
  });

  final Plan plan;
  final PlanQuote? quote;
  final DateTime? activeUntil;
  final bool selected;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final blocked = quote?.blocked ?? false;
    final upgrade = quote?.upgrade ?? false;
    final amount = quote?.amountEtb ?? plan.priceEtb;
    return Opacity(
      opacity: blocked ? 0.55 : 1,
      child: InkWell(
        onTap: blocked ? null : onTap,
        borderRadius: BorderRadius.circular(14),
        child: Container(
          margin: const EdgeInsets.only(bottom: 10),
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            color: selected && !blocked
                ? AppColors.surfaceRaised
                : AppColors.surface,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(
              color: selected && !blocked
                  ? AppColors.accent
                  : (plan.isBestValue && !blocked
                      ? AppColors.accent.withValues(alpha: .45)
                      : AppColors.border),
              width: selected && !blocked ? 1.6 : 1,
            ),
          ),
          child: Row(
            children: [
              Container(
                width: 20,
                height: 20,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  border: Border.all(
                    color: selected && !blocked
                        ? AppColors.accent
                        : AppColors.border,
                    width: 1.5,
                  ),
                ),
                child: selected && !blocked
                    ? const Icon(Icons.check, size: 12, color: AppColors.accent)
                    : null,
              ),
              const SizedBox(width: 11),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Wrap(
                      spacing: 7,
                      runSpacing: 4,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        Text(plan.name,
                            style: const TextStyle(
                                fontWeight: FontWeight.w700, fontSize: 15)),
                        if (plan.isBestValue && !blocked)
                          Container(
                            padding: const EdgeInsets.symmetric(
                                horizontal: 7, vertical: 2),
                            decoration: BoxDecoration(
                                color: AppColors.accent,
                                borderRadius: BorderRadius.circular(5)),
                            child: const Text('BEST VALUE',
                                style: TextStyle(
                                    fontSize: 9,
                                    fontWeight: FontWeight.w800,
                                    color: Colors.black)),
                          ),
                        if (upgrade)
                          Container(
                            padding: const EdgeInsets.symmetric(
                                horizontal: 7, vertical: 2),
                            decoration: BoxDecoration(
                                color: AppColors.surfaceRaised,
                                borderRadius: BorderRadius.circular(5),
                                border: Border.all(color: AppColors.border)),
                            child: const Text('UPGRADE',
                                style: TextStyle(
                                    fontSize: 9, fontWeight: FontWeight.w800)),
                          ),
                      ],
                    ),
                    const SizedBox(height: 3),
                    Text(
                      blocked
                          ? 'Active until ${_fmtDate(activeUntil)}'
                          : upgrade
                              ? '${_etb(quote?.creditEtb ?? 0)} ETB credited · ends '
                                  '${_fmtDate(quote?.targetExpiry)}'
                              : '${plan.durationDays} days · access on every device · no renewal',
                      style: const TextStyle(
                          fontSize: 11.5, color: AppColors.muted),
                    ),
                    if (plan.weeklyEtb > 0 && !blocked && !upgrade)
                      Text('≈ ${plan.weeklyEtb} ETB / week',
                          style: const TextStyle(
                              fontSize: 11.5, color: AppColors.dim)),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  if (upgrade)
                    Text('${_etb(plan.priceEtb)} ETB',
                        style: const TextStyle(
                          fontSize: 10,
                          color: AppColors.dim,
                          decoration: TextDecoration.lineThrough,
                        )),
                  Text(blocked ? '—' : '${_etb(amount)} ETB',
                      style: const TextStyle(
                          fontSize: 17, fontWeight: FontWeight.w800)),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SummaryPanel extends StatelessWidget {
  const _SummaryPanel({
    required this.plan,
    required this.quote,
    required this.methodLabel,
    required this.canBuy,
    required this.busy,
    required this.onBuy,
    required this.onSupport,
  });

  final Plan plan;
  final PlanQuote? quote;
  final String methodLabel;
  final bool canBuy;
  final bool busy;
  final VoidCallback onBuy;
  final VoidCallback onSupport;

  @override
  Widget build(BuildContext context) {
    final upgrade = quote?.upgrade ?? false;
    final blocked = quote?.blocked ?? false;
    final amount = quote?.amountEtb ?? plan.priceEtb;
    final price = '${_etb(amount)} ETB';
    return Container(
      margin: const EdgeInsets.only(top: 6),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.surfaceRaised,
        borderRadius: BorderRadius.circular(15),
        border: Border.all(color: AppColors.accent.withValues(alpha: .4)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('YOUR SELECTION',
              style: TextStyle(
                  fontSize: 9,
                  fontWeight: FontWeight.w800,
                  letterSpacing: 1.1,
                  color: AppColors.accent)),
          const SizedBox(height: 4),
          Text(plan.name,
              style:
                  const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
          const SizedBox(height: 2),
          Text(price,
              style: const TextStyle(
                  fontSize: 26,
                  fontWeight: FontWeight.w900,
                  letterSpacing: -0.8)),
          const SizedBox(height: 4),
          Text(
            upgrade
                ? '${_etb(quote?.creditEtb ?? 0)} ETB credited from your current pass. New end date ${_fmtDate(quote?.targetExpiry)}. No auto-renewal.'
                : blocked
                    ? 'This pass is already active. Choose a longer plan to add time.'
                    : 'Pay with $methodLabel securely — ${plan.durationDays} days of Premium, no auto-renewal.',
            style: const TextStyle(
                fontSize: 11.5, height: 1.5, color: AppColors.dim),
          ),
          const SizedBox(height: 12),
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              onPressed: canBuy && !busy ? onBuy : null,
              child: busy
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2))
                  : Text(upgrade
                      ? 'Upgrade for $price'
                      : 'Continue with $methodLabel'),
            ),
          ),
          const SizedBox(height: 6),
          Center(
            child: TextButton.icon(
              onPressed: onSupport,
              icon: const Icon(Icons.chat_bubble_outline, size: 13),
              label: const Text('Contact support — we answer fast',
                  style: TextStyle(fontSize: 11.5)),
            ),
          ),
        ],
      ),
    );
  }
}

class _PaySheet extends StatefulWidget {
  const _PaySheet({required this.session, this.config, this.onPaid});
  final Map<String, dynamic> session;
  final Map<String, dynamic>? config;
  final VoidCallback? onPaid;

  @override
  State<_PaySheet> createState() => _PaySheetState();
}

class _PaySheetState extends State<_PaySheet> {
  bool _verifying = false;
  bool _done = false;
  String? _error;
  Timer? _poll;

  @override
  void initState() {
    super.initState();
    // The webhook usually lands first, but a late or blocked callback must not
    // leave the reader staring at "pending" forever. Poll the authoritative
    // state while the sheet is open; a network blip is not a failed payment.
    _poll = Timer.periodic(const Duration(seconds: 6), (_) {
      if (!_done && !_verifying) _checkStatus(silent: true);
    });
    WidgetsBinding.instance
        .addPostFrameCallback((_) => _checkStatus(silent: true));
  }

  @override
  void dispose() {
    _poll?.cancel();
    super.dispose();
  }

  Map<String, dynamic> get _rails {
    final methods = widget.session['methods'];
    if (methods is Map && methods.isNotEmpty) {
      return Map<String, dynamic>.from(methods);
    }
    final fallback = widget.config?['rails'];
    return fallback is Map ? Map<String, dynamic>.from(fallback) : const {};
  }

  String? get _businessName {
    final fromSession = widget.session['businessName'];
    if (fromSession is String && fromSession.isNotEmpty) return fromSession;
    final fromConfig = widget.config?['businessName'];
    return fromConfig is String && fromConfig.isNotEmpty ? fromConfig : null;
  }

  Future<void> _openHosted() async {
    final url = widget.session['checkoutUrl'];
    if (url is! String || url.isEmpty) return;
    final uri = Uri.tryParse(url);
    if (uri == null) return;
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication)) {
      if (mounted) {
        setState(() => _error =
            'Could not open the checkout page. Copy the link instead.');
      }
    }
  }

  /// The receipt is pasted on Tikur's hosted page, where the session lives.
  /// This screen only asks the gateway for the authoritative state, so there is
  /// no second place to submit the same receipt. Silent polls stay quiet: a
  /// pending or unreachable gateway is not something to shout about.
  Future<void> _checkStatus({bool silent = false}) async {
    final paymentNumber = widget.session['paymentNumber'];
    if (paymentNumber is! String || paymentNumber.isEmpty) {
      if (!silent) setState(() => _error = 'Start a checkout first.');
      return;
    }
    if (!silent) {
      setState(() {
        _verifying = true;
        _error = null;
      });
    }
    try {
      final res = await Api.get('/payments/tikur/status/$paymentNumber');
      final map = Map<String, dynamic>.from(res as Map);
      if (!mounted) return;
      if (map['status'] == 'completed') {
        _poll?.cancel();
        final first = !_done;
        setState(() {
          _done = true;
          _verifying = false;
        });
        if (first) widget.onPaid?.call();
      } else if (map['status'] == 'review') {
        if (!silent) {
          setState(() => _error =
              'The amount needs a person to check it. Nothing is charged twice.');
        }
      } else if (!silent) {
        setState(() => _error =
            'Not confirmed yet. Finish the transfer on the secure page, then check again.');
      }
    } on ApiException catch (e) {
      if (!silent && mounted) setState(() => _error = e.message);
    } catch (_) {
      if (!silent && mounted) {
        setState(
            () => _error = 'Could not reach the payment service. Try again.');
      }
    } finally {
      if (!silent && mounted) setState(() => _verifying = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final amount = widget.session['amount'];
    return Padding(
      padding: EdgeInsets.only(
        left: 22,
        right: 22,
        top: 20,
        bottom: 22 + MediaQuery.of(context).viewInsets.bottom,
      ),
      child: SingleChildScrollView(
        child: _done
            ? Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.verified,
                      color: AppColors.success, size: 46),
                  const SizedBox(height: 12),
                  const Text('Payment verified — Premium is on.',
                      style:
                          TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
                  const SizedBox(height: 6),
                  const Text(
                    'Your plan is active on every device you sign in to.',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: AppColors.muted),
                  ),
                  const SizedBox(height: 18),
                  FilledButton(
                      onPressed: () => Navigator.pop(context),
                      child: const Text('Done')),
                ],
              )
            : Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text('Pay ${amount is num ? _etb(amount) : amount} ETB',
                      style: const TextStyle(
                          fontSize: 20, fontWeight: FontWeight.w800)),
                  const SizedBox(height: 4),
                  const Text(
                    'Open the secure page, transfer the exact amount and paste the receipt there. '
                    'Tikur Pay checks it against the bank ledger — reused or fake references are refused.',
                    style: TextStyle(
                        fontSize: 12.5, color: AppColors.muted, height: 1.5),
                  ),
                  if (_rails.isNotEmpty) ...[
                    const SizedBox(height: 14),
                    if (_businessName != null) ...[
                      Text('Pay to $_businessName',
                          style: const TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.w700,
                              color: AppColors.ink2)),
                      const SizedBox(height: 6),
                    ],
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: AppColors.bg,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: AppColors.border),
                      ),
                      child: Column(
                        children: [
                          for (final entry in _rails.entries)
                            Padding(
                              padding: const EdgeInsets.symmetric(vertical: 3),
                              child: Row(
                                children: [
                                  Text(entry.key.toUpperCase(),
                                      style: const TextStyle(
                                          fontSize: 11,
                                          color: AppColors.dim,
                                          fontWeight: FontWeight.w700)),
                                  const SizedBox(width: 10),
                                  Expanded(
                                    child: Text(
                                      ((entry.value as Map)['accountNumber'] ??
                                              (entry.value
                                                  as Map)['phoneNumber'] ??
                                              '')
                                          .toString(),
                                      textAlign: TextAlign.right,
                                      style: const TextStyle(
                                          fontFamily: 'monospace',
                                          fontWeight: FontWeight.w700),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                        ],
                      ),
                    ),
                  ],
                  const SizedBox(height: 14),
                  OutlinedButton.icon(
                    onPressed: _openHosted,
                    icon: const Icon(Icons.open_in_new, size: 16),
                    label: const Text('Open the secure checkout page'),
                  ),
                  const SizedBox(height: 18),
                  if (_error != null) ...[
                    const SizedBox(height: 10),
                    Text(_error!,
                        style: const TextStyle(
                            color: AppColors.danger, fontSize: 12.5)),
                  ],
                  const SizedBox(height: 14),
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton(
                      onPressed: _verifying ? null : _checkStatus,
                      child: _verifying
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(strokeWidth: 2))
                          : const Text('I have paid — check now'),
                    ),
                  ),
                ],
              ),
      ),
    );
  }
}
