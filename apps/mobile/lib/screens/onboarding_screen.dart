import 'dart:async';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../models.dart';
import '../theme.dart';

/// A three-step welcome, shown once per account.
///
/// Every step is optional: "Skip" finishes the flow and sets `onboardedAt` on
/// the server, so the reader is never asked again. The Telegram step is the
/// useful one — bot downloads need the link — but it does not block browsing.
class OnboardingScreen extends StatefulWidget {
  const OnboardingScreen({super.key});

  @override
  State<OnboardingScreen> createState() => _OnboardingScreenState();
}

class _OnboardingScreenState extends State<OnboardingScreen> {
  final _controller = PageController();
  int _step = 0;
  bool _saving = false;
  bool _linking = false;
  bool _waiting = false;
  List<CategoryRow> _topics = [];
  final Set<String> _picked = {};
  Timer? _poll;
  UserProfile? _me;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final me = await Api.me();
      final topics = await Api.categories();
      if (!mounted) return;
      setState(() {
        _me = me;
        _topics = topics.take(18).toList();
      });
    } catch (_) {
      // The flow still works; the fallback list below covers a failed load.
    }
  }

  @override
  void dispose() {
    _poll?.cancel();
    _controller.dispose();
    super.dispose();
  }

  Future<void> _connectTelegram() async {
    setState(() => _linking = true);
    try {
      final link = await Api.telegramLinkToken();
      final url = link['link'] as String?;
      if (url == null) return;
      final ok =
          await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
      if (!ok || !mounted) return;
      setState(() {
        _linking = false;
        _waiting = true;
      });
      final started = DateTime.now();
      _poll?.cancel();
      _poll = Timer.periodic(const Duration(seconds: 3), (timer) async {
        if (DateTime.now().difference(started) > const Duration(minutes: 3)) {
          timer.cancel();
          if (mounted) setState(() => _waiting = false);
          return;
        }
        try {
          final next = await Api.telegramLink();
          if (next['linked'] == true) {
            timer.cancel();
            if (!mounted) return;
            setState(() {
              _waiting = false;
              _me = null;
            });
            await _load();
          }
        } catch (_) {
          /* keep polling; a blip should not cancel the wait */
        }
      });
    } catch (_) {
      if (mounted) setState(() => _linking = false);
    }
  }

  Future<void> _finish({bool skipped = false}) async {
    setState(() => _saving = true);
    _poll?.cancel();
    try {
      await Api.completeOnboarding(skipped ? <String>[] : _picked.toList());
    } catch (_) {
      // Closing beats trapping the reader; the next visit asks again.
    }
    if (!mounted) return;
    Navigator.of(context).pop(true);
  }

  void _next() {
    if (_step < 2) {
      setState(() => _step += 1);
      _controller.animateToPage(_step,
          duration: const Duration(milliseconds: 220), curve: Curves.easeOut);
    } else {
      _finish();
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.bg,
      appBar: AppBar(
        backgroundColor: AppColors.bg,
        elevation: 0,
        automaticallyImplyLeading: false,
        title: Text('Welcome · ${_step + 1}/3',
            style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w800)),
        actions: [
          TextButton(
            onPressed: _saving ? null : () => _finish(skipped: true),
            child: const Text('Skip'),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            Expanded(
              child: PageView(
                controller: _controller,
                physics: const NeverScrollableScrollPhysics(),
                children: [_interests(), _telegram(), _plan()],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
              child: Row(
                children: [
                  if (_step > 0)
                    OutlinedButton(
                      onPressed: () {
                        setState(() => _step -= 1);
                        _controller.animateToPage(_step,
                            duration: const Duration(milliseconds: 220),
                            curve: Curves.easeOut);
                      },
                      child: const Text('Back'),
                    ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: FilledButton(
                      onPressed: _saving ? null : _next,
                      child: Text(_step < 2
                          ? 'Continue'
                          : _saving
                              ? 'Saving…'
                              : 'Start learning'),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _interests() {
    final topics = _topics.isNotEmpty
        ? _topics.map((c) => (slug: c.slug, name: c.name)).toList()
        : const [
            (slug: 'programming', name: 'Programming'),
            (slug: 'data', name: 'Data & AI'),
            (slug: 'design', name: 'Design'),
            (slug: 'business', name: 'Business'),
            (slug: 'math', name: 'Mathematics'),
            (slug: 'science', name: 'Science'),
            (slug: 'books', name: 'Books'),
          ];
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 20),
      children: [
        const Text('Pick a few topics',
            style: TextStyle(fontSize: 20, fontWeight: FontWeight.w900)),
        const SizedBox(height: 6),
        const Text(
          'The home page puts useful shelves first. You can still browse everything.',
          style: TextStyle(fontSize: 12.5, height: 1.5, color: AppColors.dim),
        ),
        const SizedBox(height: 16),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final topic in topics)
              FilterChip(
                label: Text(topic.name),
                selected: _picked.contains(topic.slug),
                onSelected: (on) => setState(() {
                  if (on) {
                    if (_picked.length < 8) _picked.add(topic.slug);
                  } else {
                    _picked.remove(topic.slug);
                  }
                }),
              ),
          ],
        ),
        const SizedBox(height: 10),
        Text('${_picked.length}/8 selected',
            style: const TextStyle(fontSize: 11, color: AppColors.ink5)),
      ],
    );
  }

  Widget _telegram() {
    final linked = _me?.telegramLinked ?? false;
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 20),
      children: [
        const Text('Connect Telegram',
            style: TextStyle(fontSize: 20, fontWeight: FontWeight.w900)),
        const SizedBox(height: 6),
        const Text(
          'The bot delivers files to a direct chat. The link is single-use, expires in 10 minutes, and can be moved later.',
          style: TextStyle(fontSize: 12.5, height: 1.5, color: AppColors.dim),
        ),
        const SizedBox(height: 18),
        if (linked)
          const Row(children: [
            Icon(Icons.check_circle, color: AppColors.success, size: 18),
            SizedBox(width: 8),
            Text('Telegram is connected.'),
          ])
        else
          FilledButton.icon(
            onPressed: _linking || _waiting ? null : _connectTelegram,
            icon: const Icon(Icons.send, size: 16),
            label: Text(_waiting
                ? 'Waiting for Telegram…'
                : _linking
                    ? 'Opening…'
                    : 'Connect Telegram'),
          ),
      ],
    );
  }

  Widget _plan() {
    final premium = _me?.isPremium ?? false;
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 20),
      children: [
        const Text('Choose a plan',
            style: TextStyle(fontSize: 20, fontWeight: FontWeight.w900)),
        const SizedBox(height: 6),
        const Text(
          'Both plans browse the same catalogue. Premium adds the parts that cost us money to keep running.',
          style: TextStyle(fontSize: 12.5, height: 1.5, color: AppColors.dim),
        ),
        const SizedBox(height: 16),
        _planCard(
            'Free',
            'Browse, search, save, review and download every free pack.',
            false),
        const SizedBox(height: 10),
        _planCard(
          'Premium',
          premium
              ? 'Your pass is active.'
              : 'Unlocks Premium packs, one-tap vault delivery, resume and offline library.',
          true,
          action:
              premium ? null : () => Navigator.pushNamed(context, '/premium'),
        ),
      ],
    );
  }

  Widget _planCard(String title, String body, bool premium,
      {VoidCallback? action}) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
            color: premium
                ? AppColors.premium.withValues(alpha: .4)
                : AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: [
            Icon(premium ? Icons.workspace_premium : Icons.explore,
                size: 18, color: premium ? AppColors.premium : AppColors.ink2),
            const SizedBox(width: 8),
            Text(title,
                style:
                    const TextStyle(fontSize: 15, fontWeight: FontWeight.w800)),
          ]),
          const SizedBox(height: 6),
          Text(body,
              style: const TextStyle(
                  fontSize: 12.5, height: 1.5, color: AppColors.dim)),
          if (action != null) ...[
            const SizedBox(height: 10),
            OutlinedButton(onPressed: action, child: const Text('See Premium')),
          ],
        ],
      ),
    );
  }
}
