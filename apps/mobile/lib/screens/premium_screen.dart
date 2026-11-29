import 'dart:async';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../models.dart';
import '../theme.dart';
import '../widgets/ui.dart';

/// Premium, with the real checkout attached.
///
/// The screen used to be a price list with no way to buy: tapping a plan did
/// nothing. This opens a Tikur Pay session on the server (which fixes the
/// amount), then either sends the customer to the hosted page or lets them
/// paste the bank receipt here. The server verifies the transfer against the
/// bank ledger and unlocks the plan; the app only reports what it decided.

/// A short, unambiguous date ("20 Dec 2026") without pulling in `intl`.
String _fmtDate(DateTime? d) {
  if (d == null) return '—';
  const months = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];
  final local = d.toLocal();
  return '${local.day} ${months[local.month - 1]} ${local.year}';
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

  /// What each plan costs *this* reader. Null while signed out or unreachable.
  PlanStatus? _status;

  /// Receiving accounts and the business name, used when a checkout session
  /// does not carry its own copy of the rails.
  Map<String, dynamic>? _tikur;
  bool _failed = false;
  final _giftController = TextEditingController();
  bool _redeeming = false;

  @override
  void dispose() {
    _giftController.dispose();
    super.dispose();
  }

  Future<void> _redeem() async {
    final code = _giftController.text.trim();
    if (code.length < 3) return;
    final token = await Api.loadToken();
    if (token == null) {
      if (mounted) Navigator.pushNamed(context, '/auth');
      return;
    }
    setState(() => _redeeming = true);
    try {
      final r = await Api.redeem(code);
      _giftController.clear();
      _say(r['already'] == true
          ? 'That code is already on this account'
          : 'Gift code applied — Premium extended');
    } on ApiException catch (e) {
      _say(e.message);
    } catch (_) {
      _say('Could not redeem that code. Check your connection and try again.');
    } finally {
      if (mounted) setState(() => _redeeming = false);
    }
  }

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _failed = false;
      _plans = null;
    });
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
      if (mounted) {
        setState(() {
          _plans = plans;
          _status = status;
          _tikur = tikur;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _failed = true);
    }
  }

  Future<void> _start(Plan plan) async {
    final quote = _status?.quoteFor(plan.id);
    if (quote != null && quote.blocked) return;
    final token = await Api.loadToken();
    if (token == null) {
      if (mounted) Navigator.pushNamed(context, '/auth');
      return;
    }
    setState(() => _busy = plan.id);
    try {
      final data =
          await Api.post('/payments/tikur/checkout', {'planId': plan.id});
      if (!mounted) return;
      await showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        backgroundColor: AppColors.surface,
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
        ),
        builder: (_) =>
            _PaySheet(session: Map<String, dynamic>.from(data as Map), config: _tikur),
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
        .showSnackBar(SnackBar(content: Text(message)));
  }

  @override
  Widget build(BuildContext context) {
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
            const Text(
              'Every course.\nEvery file.',
              style: TextStyle(
                  fontSize: 28,
                  fontWeight: FontWeight.w800,
                  height: 1.15,
                  letterSpacing: -0.5),
            ),
            const SizedBox(height: 20),
            const _Benefit(
                icon: Icons.download_for_offline_outlined,
                title: 'Offline library',
                desc: 'App-hosted lessons saved on this phone'),
            const _Benefit(
                icon: Icons.workspace_premium_outlined,
                title: 'Certificates',
                desc: 'A numbered certificate for each finished course'),
            const _Benefit(
                icon: Icons.bolt,
                title: 'Early access',
                desc: 'New lesson drops reach you seven days first'),
            const _Benefit(
                icon: Icons.auto_awesome,
                title: 'Bigger AI quota',
                desc: 'A much larger daily assistant allowance'),
            const SizedBox(height: 24),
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
                    Text('${_status!.active!.planName} pass is active',
                        style: const TextStyle(
                            fontSize: 14, fontWeight: FontWeight.w800)),
                    const SizedBox(height: 4),
                    Text(
                      'Ends ${_fmtDate(_status!.active!.expiresAt)}. A longer plan can '
                      'start now — the unused part of this pass is credited, so you '
                      'pay only the difference.',
                      style: const TextStyle(
                          fontSize: 12.5, color: AppColors.muted, height: 1.5),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 16),
            ],
            if (_failed)
              Column(
                children: [
                  const Text(
                    "We couldn't load the plans. Nothing was charged — try again.",
                    textAlign: TextAlign.center,
                    style: TextStyle(
                        fontSize: 13, color: AppColors.muted, height: 1.5),
                  ),
                  const SizedBox(height: 12),
                  OutlinedButton(onPressed: _load, child: const Text('Retry')),
                ],
              )
            else if (_plans == null)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 28),
                child: Center(child: CircularProgressIndicator(strokeWidth: 2)),
              )
            else
              for (final plan in _plans!)
                _PlanCard(
                  plan: plan,
                  quote: _status?.quoteFor(plan.id),
                  activeUntil: _status?.active?.expiresAt,
                  busy: _busy == plan.id,
                  onTap: _busy == null ? () => _start(plan) : null,
                ),
            const SizedBox(height: 12),
            Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                  color: AppColors.surface,
                  borderRadius: BorderRadius.circular(14)),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('Have a gift code?',
                      style:
                          TextStyle(fontWeight: FontWeight.w700, fontSize: 14)),
                  const SizedBox(height: 4),
                  const Text(
                    'A code from a friend or a promotion extends Premium on this account.',
                    style: TextStyle(
                        fontSize: 12, color: AppColors.muted, height: 1.4),
                  ),
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      Expanded(
                        child: TextField(
                          controller: _giftController,
                          textCapitalization: TextCapitalization.characters,
                          decoration: const InputDecoration(
                              hintText: 'SYN-XXXXXXXX', isDense: true),
                        ),
                      ),
                      const SizedBox(width: 8),
                      FilledButton(
                        onPressed: _redeeming ? null : _redeem,
                        child: Text(_redeeming ? 'Checking…' : 'Redeem'),
                      ),
                    ],
                  ),
                ],
              ),
            ),
            const SizedBox(height: 12),
            const Text(
              'Pay with any Ethiopian bank or wallet through Tikur Pay. The transfer is '
              'verified against the bank ledger and unlocks Premium automatically.',
              textAlign: TextAlign.center,
              style:
                  TextStyle(fontSize: 12, color: AppColors.muted, height: 1.5),
            ),
          ],
        ),
      ),
    );
  }
}

class _PaySheet extends StatefulWidget {
  const _PaySheet({required this.session, this.config});
  final Map<String, dynamic> session;
  final Map<String, dynamic>? config;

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
    WidgetsBinding.instance.addPostFrameCallback((_) => _checkStatus(silent: true));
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
        setState(() {
          _done = true;
          _verifying = false;
        });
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
                  Text(
                      'Pay ${amount is num ? amount.toStringAsFixed(0) : amount} ETB',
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

class _Benefit extends StatelessWidget {
  const _Benefit({required this.icon, required this.title, required this.desc});

  final IconData icon;
  final String title;
  final String desc;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: Row(
        children: [
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
                color: AppColors.accent.withValues(alpha: 0.15),
                borderRadius: BorderRadius.circular(12)),
            child: Icon(icon, color: AppColors.accent),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title,
                    style: const TextStyle(
                        fontWeight: FontWeight.w700, fontSize: 15)),
                Text(desc,
                    style:
                        const TextStyle(fontSize: 13, color: AppColors.muted)),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _PlanCard extends StatelessWidget {
  const _PlanCard(
      {required this.plan,
      required this.quote,
      required this.activeUntil,
      required this.busy,
      required this.onTap});

  final Plan plan;
  final PlanQuote? quote;
  final DateTime? activeUntil;
  final bool busy;
  final VoidCallback? onTap;

  static String _etb(double value) {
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

  @override
  Widget build(BuildContext context) {
    final monthly = plan.durationDays > 0 && plan.durationDays % 30 == 0
        ? plan.durationDays ~/ 30
        : null;
    final headline = monthly != null
        ? '$monthly ${monthly == 1 ? 'Month' : 'Months'}'
        : plan.name;
    final blocked = quote?.blocked ?? false;
    final upgrade = quote?.upgrade ?? false;
    final amount = quote?.amountEtb ?? plan.priceEtb;

    return Opacity(
      opacity: blocked ? 0.55 : 1,
      child: InkWell(
        onTap: blocked ? null : onTap,
        borderRadius: BorderRadius.circular(14),
        child: Container(
          margin: const EdgeInsets.only(bottom: 12),
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            color: AppColors.surface,
            borderRadius: BorderRadius.circular(14),
            border: plan.isBestValue && !blocked
                ? Border.all(color: AppColors.accent, width: 2)
                : null,
          ),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Text(headline,
                            style: const TextStyle(
                                fontWeight: FontWeight.w700, fontSize: 16)),
                        if (plan.isBestValue && !blocked) ...[
                          const SizedBox(width: 8),
                          Container(
                            padding: const EdgeInsets.symmetric(
                                horizontal: 8, vertical: 2),
                            decoration: BoxDecoration(
                                color: AppColors.accent,
                                borderRadius: BorderRadius.circular(6)),
                            child: const Text('BEST VALUE',
                                style: TextStyle(
                                    fontSize: 10,
                                    fontWeight: FontWeight.w800,
                                    color: Colors.black)),
                          ),
                        ],
                        if (upgrade) ...[
                          const SizedBox(width: 8),
                          Container(
                            padding: const EdgeInsets.symmetric(
                                horizontal: 8, vertical: 2),
                            decoration: BoxDecoration(
                                color: AppColors.surfaceRaised,
                                borderRadius: BorderRadius.circular(6)),
                            child: const Text('UPGRADE',
                                style: TextStyle(
                                    fontSize: 10, fontWeight: FontWeight.w800)),
                          ),
                        ],
                      ],
                    ),
                    Text(
                      blocked
                          ? 'Active until ${_fmtDate(activeUntil)}'
                          : upgrade
                              ? '${_etb(quote?.creditEtb ?? 0)} ETB credited · ends '
                                  '${_fmtDate(quote?.targetExpiry)}'
                              : '${plan.durationDays} days · access on every device · no renewal',
                      style:
                          const TextStyle(fontSize: 12, color: AppColors.muted),
                    ),
                    if (plan.weeklyEtb > 0 && !blocked && !upgrade)
                      Text('≈ ${plan.weeklyEtb} ETB / week',
                          style: const TextStyle(
                              fontSize: 12, color: AppColors.muted)),
                  ],
                ),
              ),
              if (busy)
                const SizedBox(
                    width: 20,
                    height: 20,
                    child: CircularProgressIndicator(strokeWidth: 2))
              else ...[
                Column(
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    if (upgrade)
                      Text('${_etb(plan.priceEtb)} ETB',
                          style: const TextStyle(
                            fontSize: 11,
                            color: AppColors.dim,
                            decoration: TextDecoration.lineThrough,
                          )),
                    Text(blocked ? '—' : '${_etb(amount)} ETB',
                        style: const TextStyle(
                            fontSize: 20, fontWeight: FontWeight.w800)),
                  ],
                ),
                const SizedBox(width: 6),
                Icon(blocked ? Icons.lock_outline : Icons.chevron_right,
                    color: AppColors.dim, size: 18),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
