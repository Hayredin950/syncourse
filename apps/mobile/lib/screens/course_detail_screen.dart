import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../models.dart';
import '../offline.dart';
import '../theme.dart';
import '../widgets/staff_edit.dart';
import '../widgets/ui.dart';

const _webApp = 'https://syncourse.pages.dev';
const _bot = 'https://t.me/syncourse_bot';

String _botLink(String payload) => '$_bot?start=$payload';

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

String _compact(int n) {
  if (n >= 1000000) return '${(n / 1000000).toStringAsFixed(1)}m';
  if (n >= 1000) return '${(n / 1000).toStringAsFixed(n >= 10000 ? 0 : 1)}k';
  return '$n';
}

String _bytesLabel(double? mb) {
  if (mb == null) return 'Telegram attachment';
  if (mb >= 1024) return '${(mb / 1024).toStringAsFixed(1)} GB';
  return '${mb.toStringAsFixed(mb >= 10 ? 0 : 1)} MB';
}

/// Cloudinary ids (`hsjghfs0im0k6l1p2fzj`) say nothing to a reader. The web's
/// `isOpaqueFileName` decides when a name is noise, and `mediaTitle` falls back
/// to the caption or the generic noun. Keep the two clients' rules identical.
bool _isOpaqueFileName(String name) {
  final parts = name.split('/');
  var stem = parts.isEmpty ? name : parts.last;
  stem =
      stem.replaceFirst(RegExp(r'\.[a-z0-9]{1,5}$', caseSensitive: false), '');
  if (stem.length < 12 || RegExp(r'[\s._-]').hasMatch(stem)) return false;
  if (!RegExp(r'\d').hasMatch(stem)) return false;
  final letters = stem.replaceAll(RegExp(r'[^a-z]', caseSensitive: false), '');
  final vowels = stem.replaceAll(RegExp(r'[^aeiou]', caseSensitive: false), '');
  return letters.isNotEmpty && vowels.length / letters.length < .25;
}

String _mediaTitle(TelegramFile f, String fallback) {
  final name = f.fileName?.trim();
  if (name != null && name.isNotEmpty && !_isOpaqueFileName(name)) return name;
  final cap = f.caption?.trim();
  if (cap != null && cap.isNotEmpty) return cap;
  return fallback;
}

String _fileBytes(int bytes) {
  if (bytes >= 1024 * 1024 * 1024) {
    return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(1)} GB';
  }
  if (bytes >= 1024 * 1024) {
    return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
  }
  if (bytes >= 1024) return '${(bytes / 1024).toStringAsFixed(0)} KB';
  return '$bytes B';
}

class _Module {
  _Module(this.title);
  final String? title;
  final List<TelegramFile> files = [];
  double sizeMb = 0;
}

List<_Module> _groupFiles(List<TelegramFile> files) {
  final sorted = [...files]..sort((a, b) {
      final m = a.moduleOrder.compareTo(b.moduleOrder);
      return m != 0 ? m : a.partIndex.compareTo(b.partIndex);
    });
  final byKey = <String, _Module>{};
  final out = <_Module>[];
  for (final f in sorted) {
    final key = f.moduleTitle ?? '__ungrouped__';
    final g = byKey.putIfAbsent(key, () {
      final created = _Module(f.moduleTitle);
      out.add(created);
      return created;
    });
    g.files.add(f);
    g.sizeMb += f.fileSizeMb ?? 0;
  }
  return out;
}

class CourseDetailScreen extends StatefulWidget {
  const CourseDetailScreen({super.key, required this.slug});

  final String slug;

  @override
  State<CourseDetailScreen> createState() => _CourseDetailScreenState();
}

class _CourseDetailScreenState extends State<CourseDetailScreen>
    with WidgetsBindingObserver {
  CourseDetail? _course;
  List<CourseSummary> _similar = const [];
  Map<String, dynamic>? _progress;

  /// The server's live entitlement and price for this course.
  Map<String, dynamic>? _access;

  /// The same per-course rules the premium screen reads, so the copy here can
  /// quote the real access window and allowance instead of a baked-in number.
  Map<String, dynamic>? _pricing;
  bool _buying = false;
  bool _loading = true;
  bool _failed = false;
  bool _saved = false;
  bool _liked = false;
  int _likeCount = 0;
  int _myRating = 0;
  List<Review> _reviews = const [];
  int _reviewTotal = 0;
  int _reviewPage = 1;
  bool _reviewsExpanded = false;
  bool _reviewsBusy = false;
  bool _markingUnit = false;
  String? _openSection;
  // The pack can hold dozens of modules; four shows what is inside without
  // pushing reviews a long way down the page.
  bool _filesExpanded = false;
  bool _argsRead = false;
  bool _openDownloadsOnLoad = false;
  bool _autoOpenedDownloads = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _load();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // The checkout opens in the browser. When the reader comes back, the bank
    // may already have confirmed, so re-ask instead of showing a stale lock.
    if (state == AppLifecycleState.resumed) {
      _refreshAccess();
      _loadProgress();
    }
  }

  Future<void> _refreshAccess() async {
    try {
      final a = await Api.courseAccess(widget.slug);
      Map<String, dynamic>? pricing = _pricing;
      if (pricing == null) {
        try {
          pricing = await Api.coursePricing();
        } catch (_) {
          // The panel still works; it just omits the numeric limits.
        }
      }
      if (mounted) {
        setState(() {
          _access = a;
          if (pricing != null) _pricing = pricing;
        });
      }
    } catch (_) {
      // Public and signed-out readers still get the price from the same route.
    }
  }

  Future<void> _loadProgress() async {
    try {
      final p = await Api.courseProgress(widget.slug);
      if (mounted) setState(() => _progress = p);
    } catch (_) {
      // Signed-out readers get zeroed progress from the public route.
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_argsRead) return;
    _argsRead = true;
    final args = ModalRoute.of(context)?.settings.arguments;
    if (args is Map && args['openDownloads'] == true) {
      _openDownloadsOnLoad = true;
    }
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _failed = false;
    });
    try {
      final d = await Api.courseDetail(widget.slug);
      if (!mounted) return;
      setState(() {
        _course = d;
        _saved = d.saved;
        _liked = d.liked;
        _likeCount = d.likeCount;
        _myRating = d.myRating;
        _reviews = d.reviews;
        _reviewTotal = d.reviewTotal > 0 ? d.reviewTotal : d.reviews.length;
        _reviewPage = 1;
        _reviewsExpanded = false;
        _filesExpanded = false;
        _openSection = d.sections.where((s) => s.lessons.isNotEmpty).isNotEmpty
            ? d.sections.firstWhere((s) => s.lessons.isNotEmpty).id
            : null;
        _loading = false;
      });
      await _loadSidePanels();
      if (mounted && _openDownloadsOnLoad && !_autoOpenedDownloads) {
        _autoOpenedDownloads = true;
        final hasLessons = d.sections.any((s) => s.lessons.isNotEmpty);
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) _openDownloads(d, hasLessons);
        });
      }
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _failed = true;
        _loading = false;
      });
    }
  }

  Future<void> _loadSidePanels() async {
    await _loadProgress();
    await _refreshAccess();
    try {
      final rows = await Api.similar(widget.slug, limit: 8);
      if (mounted) {
        setState(
            () => _similar = rows.where((c) => c.id != _course?.id).toList());
      }
    } catch (_) {
      // A short rail is better than a mislabelled one.
    }
  }

  void _toast(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  Future<bool> _requireAuth() async {
    if (await Api.loadToken() != null) return true;
    if (!mounted) return false;
    await Navigator.pushNamed(context, '/auth');
    return mounted && await Api.loadToken() != null;
  }

  Future<void> _openUrl(String url) async {
    final uri = Uri.tryParse(url);
    if (uri == null) return;
    final ok = await launchUrl(uri, mode: LaunchMode.externalApplication);
    if (!ok) _toast('Could not open $url');
  }

  /// The live answer, falling back to the lock state embedded in the course so
  /// the first frame already knows a pack is closed.
  Map<String, dynamic> _lockFor(CourseDetail c) {
    final a = _access?['access'] ?? c.access;
    return a is Map ? Map<String, dynamic>.from(a) : const {};
  }

  /// The server decides; `isPremium` is only the fallback for an older API.
  bool _downloadLocked(CourseDetail c) {
    final live = _lockFor(c);
    if (live.isNotEmpty) return live['canDownload'] != true;
    return c.isPremium && _progress?['premiumActive'] != true;
  }

  double? get _coursePriceEtb {
    final price = _access?['price'];
    if (price is! Map) return null;
    return (price['priceEtb'] as num?)?.toDouble();
  }

  Future<void> _buy(CourseDetail c, String kind) async {
    if (!await _requireAuth()) return;
    setState(() => _buying = true);
    try {
      final r = await Api.courseCheckout(c.slug, kind);
      final url = r['checkoutUrl'] as String?;
      if (url == null || url.isEmpty) {
        _toast('Checkout could not be started. Nothing was charged.');
        return;
      }
      await _openUrl(url);
      if (!mounted) return;
      _toast(
          'Finish the transfer on the secure page. Access unlocks when the bank confirms — nothing is charged twice.');
      await _refreshAccess();
    } on ApiException catch (e) {
      _toast(e.message);
    } catch (_) {
      _toast('Could not start the checkout. Nothing was charged.');
    } finally {
      if (mounted) setState(() => _buying = false);
    }
  }

  /// The same real price and next step the web course page explains. The
  /// server owns every number; this panel only renders the answer.
  Widget _accessPanel(CourseDetail c) {
    final lock = _lockFor(c);
    final priceRow = _access?['price'] is Map
        ? Map<String, dynamic>.from(_access!['price'] as Map)
        : const <String, dynamic>{};
    final price = _coursePriceEtb;
    final early = c.earlyAccessUntil;
    final earlyLocked = early != null && early.isAfter(DateTime.now());
    final reason = lock['reason'] as String?;
    final memberPrice = (lock['memberPriceEtb'] as num?)?.toDouble();
    final memberPct = (lock['memberDiscountPct'] as num?)?.toInt() ?? 0;
    final extraOffered =
        (lock['extraDownloadOffered'] ?? priceRow['extraDownloadOffered']) ==
            true;
    final extraEtb = ((lock['extraDownloadEtb'] as num?) ??
            (priceRow['extraDownloadEtb'] as num?))
        ?.toDouble();
    final extra = lock['extraDownloads'];
    final rentalsUsed = extra is Map ? (extra['used'] as num?)?.toInt() : null;
    final rentalsLimit =
        extra is Map ? (extra['limit'] as num?)?.toInt() : null;
    final rentalsLeft = rentalsUsed == null || rentalsLimit == null
        ? null
        : (rentalsLimit - rentalsUsed).clamp(0, rentalsLimit);
    final purchases = lock['memberPurchases'];
    final memberUsed =
        purchases is Map ? (purchases['used'] as num?)?.toInt() : null;
    final memberLimit =
        purchases is Map ? (purchases['limit'] as num?)?.toInt() : null;
    final memberBuysLeft = memberUsed == null || memberLimit == null
        ? null
        : (memberLimit - memberUsed).clamp(0, memberLimit);
    final quota = lock['quota'];
    final quotaLimit = quota is Map ? (quota['limit'] as num?)?.toInt() : null;
    final monthlyDownloads =
        (_pricing?['subscriptionDownloadsPerMonth'] as num?)?.toInt() ??
            quotaLimit;
    final purchaseDays = (_pricing?['purchaseAccessDays'] as num?)?.toInt();
    final rentalAvailable = extraOffered &&
        extraEtb != null &&
        (rentalsLeft == null || rentalsLeft > 0);
    // A member price needs an unused member-priced purchase; a plain purchase
    // only needs a price. The server refuses either way when the cap is hit.
    final memberBuyAvailable =
        memberPrice == null ? price != null : (memberBuysLeft ?? 1) > 0;
    final buyPrice = memberPrice ?? price;

    String title;
    String body;
    final actions = <Widget>[];

    if (earlyLocked && !c.isPremium) {
      title = 'Premium members get this course first';
      body =
          'This free course opens to everyone on ${_shortDate(early)}. Until then '
          'the files stay with members. No purchase is needed — come back on that date.';
      actions.add(OutlinedButton(
        onPressed: () => Navigator.pushNamed(context, '/premium'),
        child: const Text('See what Premium includes'),
      ));
    } else if (reason == 'quota') {
      final allowance = monthlyDownloads == null
          ? 'a fixed number of course downloads every 30 days'
          : '$monthlyDownloads course downloads every 30 days';
      final keep = purchaseDays == null
          ? 'keep it even if the pass ends'
          : 'keep it for $purchaseDays days from purchase';
      title = quotaLimit == null
          ? "This month's included downloads are used"
          : 'The $quotaLimit included downloads are used this month';
      body =
          'A subscription includes $allowance. You can rent this course until the '
          'pass ends, buy it at the member price and $keep, or wait for the '
          'allowance to reset.';
      if (rentalAvailable) {
        actions.add(FilledButton.tonal(
          onPressed: _buying ? null : () => _buy(c, 'extra_download'),
          child: Text(_buying
              ? 'Opening checkout…'
              : 'Rent until pass ends · ${_etb(extraEtb)} ETB'),
        ));
      }
      if (memberBuyAvailable) {
        actions.add(FilledButton(
          onPressed:
              _buying || buyPrice == null ? null : () => _buy(c, 'course'),
          child: Text(_buying
              ? 'Opening checkout…'
              : memberPrice != null
                  ? 'Keep it · ${_etb(memberPrice)} ETB'
                  : 'Buy this course · ${buyPrice == null ? '—' : _etb(buyPrice)} ETB'),
        ));
      } else {
        actions.add(OutlinedButton(
          onPressed: () => Navigator.pushNamed(context, '/premium'),
          child: const Text("Wait for next month's allowance"),
        ));
      }
    } else {
      title = buyPrice != null
          ? 'Get this course · ${_etb(buyPrice)} ETB'
          : 'Get this course';
      final keep = purchaseDays == null
          ? 'and keeps it even if a subscription later ends'
          : 'for $purchaseDays days and keeps it even if a subscription later ends';
      final monthly = monthlyDownloads == null
          ? 'a monthly allowance of premium course downloads'
          : '$monthlyDownloads course downloads a month';
      body =
          'One payment unlocks this course $keep. Or subscribe for $monthly, '
          'a member price on extra courses and every other premium course.';
      actions.add(FilledButton(
        onPressed: _buying || buyPrice == null ? null : () => _buy(c, 'course'),
        child: Text(_buying
            ? 'Opening checkout…'
            : buyPrice == null
                ? 'Get this course'
                : 'Buy this course · ${_etb(buyPrice)} ETB'),
      ));
      actions.add(TextButton(
        onPressed: () => Navigator.pushNamed(context, '/premium'),
        child: const Text('Subscribe instead'),
      ));
    }

    final notes = <String>[
      purchaseDays == null
          ? 'The rental ends with your pass. Buying keeps the course even if the pass ends first.'
          : 'The rental ends with your pass. Buying keeps the course for $purchaseDays days from purchase, even if the pass ends first.',
      if (memberPrice != null)
        'Member price ${_etb(memberPrice)} ETB${memberPct > 0 ? ' ($memberPct% off)' : ''}.',
      if (!extraOffered)
        'The rental is not offered on this course because the member price is already lower.',
      if (!memberBuyAvailable && memberLimit != null)
        'The $memberLimit member-priced purchases this month are used.',
      if (rentalAvailable && rentalsLeft != null && rentalsLimit != null)
        '$rentalsLeft of $rentalsLimit rentals left this month.'
      else if (extraOffered && rentalsLeft == 0)
        'The extra rentals this month are used.',
    ];

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(15),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(15),
        border: Border.all(color: AppColors.accent.withValues(alpha: .35)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(title,
              style:
                  const TextStyle(fontSize: 14.5, fontWeight: FontWeight.w800)),
          const SizedBox(height: 5),
          Text(body,
              style: const TextStyle(
                  fontSize: 12, height: 1.55, color: AppColors.muted)),
          const SizedBox(height: 12),
          Wrap(spacing: 8, runSpacing: 8, children: actions),
          const SizedBox(height: 10),
          for (final note in notes)
            Padding(
              padding: const EdgeInsets.only(bottom: 3),
              child: Text('• $note',
                  style: const TextStyle(
                      fontSize: 10.5, height: 1.5, color: AppColors.dim)),
            ),
        ],
      ),
    );
  }

  Future<void> _share() async {
    final c = _course;
    if (c == null) return;
    await Clipboard.setData(ClipboardData(text: '$_webApp/courses/${c.slug}'));
    _toast('Course link copied');
  }

  Future<void> _toggleSave() async {
    if (!await _requireAuth()) return;
    try {
      await Api.toggleSave(widget.slug);
      if (!mounted) return;
      setState(() => _saved = !_saved);
      _toast(_saved ? 'Saved to your library' : 'Removed from saved');
    } catch (e) {
      _toast('$e');
    }
  }

  Future<void> _toggleLike() async {
    if (!await _requireAuth()) return;
    try {
      await Api.toggleLike(widget.slug);
      if (!mounted) return;
      setState(() {
        _liked = !_liked;
        _likeCount += _liked ? 1 : -1;
      });
    } catch (e) {
      _toast('$e');
    }
  }

  Future<void> _rate(int stars) async {
    final c = _course;
    if (c == null) return;
    if (!await _requireAuth()) return;
    try {
      await Api.rateCourse(c.id, stars);
      if (!mounted) return;
      setState(() => _myRating = stars);
      _toast('Rated $stars star${stars == 1 ? '' : 's'}');
      await _load();
    } catch (e) {
      _toast('$e');
    }
  }

  Future<void> _addToList() async {
    final c = _course;
    if (c == null) return;
    if (!await _requireAuth()) return;
    try {
      final lists = await Api.myLists();
      if (!mounted) return;
      final chosen = await showModalBottomSheet<CourseCollection>(
        context: context,
        isScrollControlled: true,
        backgroundColor: AppColors.surface,
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
        ),
        builder: (context) => _ListPicker(lists: lists),
      );
      if (chosen == null) return;
      await Api.addListItems(chosen.id, [c.id]);
      _toast('Added to ${chosen.name}');
    } catch (e) {
      _toast('$e');
    }
  }

  Future<void> _toggleUnit(String unitId, bool done) async {
    if (!await _requireAuth()) return;
    setState(() => _markingUnit = true);
    try {
      final p = await Api.setCourseUnitProgress(widget.slug, unitId, !done);
      if (mounted) setState(() => _progress = p);
    } on ApiException catch (e) {
      _toast(e.message);
    } catch (_) {
      _toast('Could not save your progress');
    } finally {
      if (mounted) setState(() => _markingUnit = false);
    }
  }

  Future<void> _issueCertificate() async {
    try {
      final r = await Api.issueCertificate(widget.slug);
      final serial = r['serial'] as String?;
      _toast('Certificate issued${serial == null ? '' : ' · $serial'}');
      try {
        final p = await Api.courseProgress(widget.slug);
        if (mounted) setState(() => _progress = p);
      } catch (_) {}
    } on ApiException catch (e) {
      _toast(e.message);
    } catch (_) {
      _toast('Could not issue the certificate');
    }
  }

  LessonLite? _firstLesson(CourseDetail c) {
    for (final s in c.sections) {
      if (s.lessons.isNotEmpty) return s.lessons.first;
    }
    return null;
  }

  Future<void> _downloadOffline(CourseDetail c, bool hasLessons) async {
    // Show the badge, but do not send a reader to a download the server will
    // refuse. The live access object covers owned, quota and early-access locks.
    if (_downloadLocked(c)) {
      _toast('This course is not unlocked for downloads yet');
      await Navigator.pushNamed(context, '/premium');
      return;
    }
    if (!hasLessons) {
      // Telegram caps start payloads, and the latest slug overflows it. The bot
      // accepts the cuid, so send that and every course stays reachable.
      await _openUrl(_botLink('dl_${c.id}'));
      return;
    }
    if (!await _requireAuth()) return;
    var progress = 0.0;
    var label = 'Preparing…';
    if (!mounted) return;
    showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setLocal) {
          _offlineProgress = (p, l) {
            if (!ctx.mounted) return;
            setLocal(() {
              progress = p;
              label = l;
            });
          };
          return AlertDialog(
            backgroundColor: AppColors.surface,
            title: const Text('Downloading for offline'),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                LinearProgressIndicator(value: progress == 0 ? null : progress),
                const SizedBox(height: 10),
                Text(
                  progress == 0
                      ? 'Preparing…'
                      : '${(progress * 100).toStringAsFixed(0)}% · $label',
                  style: const TextStyle(fontSize: 12, color: AppColors.dim),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
              ],
            ),
          );
        },
      ),
    );
    try {
      await Future<void>.delayed(const Duration(milliseconds: 80));
      await OfflineStore.download(
        c.slug,
        onProgress: (p, l) => _offlineProgress?.call(p, l),
      );
      if (!mounted) return;
      Navigator.of(context, rootNavigator: true).pop();
      _toast('${c.title} is ready offline');
    } catch (e) {
      if (!mounted) return;
      Navigator.of(context, rootNavigator: true).pop();
      _toast('$e');
    } finally {
      _offlineProgress = null;
    }
  }

  void Function(double, String)? _offlineProgress;

  /// The web's "Available downloads" modal: the whole course through the bot,
  /// every linked Telegram part, and the curriculum, all before a reader taps
  /// a several-hundred-megabyte file. Offline saving is the app's extra row.
  Future<void> _openDownloads(CourseDetail c, bool hasLessons) async {
    final locked = _downloadLocked(c);
    final modules = _groupFiles(c.telegramFiles);
    final lock = _lockFor(c);
    final early = c.earlyAccessUntil;
    final earlyLocked = early != null && early.isAfter(DateTime.now());
    final quota = lock['quota'];
    final quotaLimit = quota is Map ? (quota['limit'] as num?)?.toInt() : null;
    final monthlyDownloads =
        (_pricing?['subscriptionDownloadsPerMonth'] as num?)?.toInt() ??
            quotaLimit;
    // The sheet must say why the files are closed. "Part of Premium" is a lie
    // for a member who has used the monthly allowance or for a free course
    // still inside its early-access window.
    final quotaLocked = locked && !earlyLocked && lock['reason'] == 'quota';
    final String lockedTitle;
    final String lockedBody;
    if (earlyLocked) {
      lockedTitle = 'Premium members get this course first';
      lockedBody =
          'This free course opens to everyone on ${_shortDate(early)}. Until '
          'then the files stay with members. No purchase is needed — come back '
          'on that date.';
    } else if (quotaLocked) {
      lockedTitle = quotaLimit == null
          ? "This month's included downloads are used"
          : 'The $quotaLimit included downloads are used this month';
      lockedBody = monthlyDownloads == null
          ? 'A subscription includes a fixed number of course downloads every '
              '30 days. Rent this course until the pass ends, buy it at the '
              'member price, or wait for the allowance to reset.'
          : 'A subscription includes $monthlyDownloads course downloads every '
              '30 days. Rent this course until the pass ends, buy it at the '
              'member price, or wait for the allowance to reset.';
    } else {
      lockedTitle = 'Buy this course or subscribe to unlock the files';
      lockedBody =
          'The module list and archive manifests are shown above. The files '
          'themselves unlock with a purchase or an active Premium plan.';
    }
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
      builder: (ctx) => _DownloadSheet(
        course: c,
        modules: modules,
        curriculum: c.sections.where((s) => s.lessons.isNotEmpty).toList(),
        locked: locked,
        lockedTitle: lockedTitle,
        lockedBody: lockedBody,
        quotaLocked: quotaLocked,
        hasLessons: hasLessons,
        onOpenBot: (payload, message) {
          Navigator.pop(ctx);
          _toast(message);
          _openUrl(_botLink(payload));
        },
        onOffline: () {
          Navigator.pop(ctx);
          _downloadOffline(c, hasLessons);
        },
        onPremium: () {
          Navigator.pop(ctx);
          Navigator.pushNamed(context, '/premium');
        },
        onOpenLesson: (lessonId) {
          Navigator.pop(ctx);
          Navigator.pushNamed(context, '/courses/${c.slug}/lessons/$lessonId');
        },
      ),
    );
  }

  Future<void> _writeReview({Review? replyTo, Review? editing}) async {
    final c = _course;
    if (c == null) return;
    if (!await _requireAuth()) return;
    final controller = TextEditingController(text: editing?.body ?? '');
    var spoilers = editing?.containsSpoilers ?? false;
    final title = editing != null
        ? 'Edit review'
        : replyTo != null
            ? 'Reply to ${replyTo.userName}'
            : 'Write a review';
    final ok = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
      builder: (context) => StatefulBuilder(
        builder: (context, setSheet) => Padding(
          padding: EdgeInsets.fromLTRB(
              20, 20, 20, 20 + MediaQuery.of(context).viewInsets.bottom),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(title,
                  style: const TextStyle(
                      fontSize: 20, fontWeight: FontWeight.w800)),
              const SizedBox(height: 4),
              Text(
                  replyTo == null
                      ? 'One review per course. You can edit or delete it later.'
                      : 'Keep it useful for the next learner.',
                  style: const TextStyle(fontSize: 11.5, color: AppColors.dim)),
              const SizedBox(height: 14),
              TextField(
                controller: controller,
                maxLines: 5,
                autofocus: true,
                decoration: const InputDecoration(
                    hintText: 'What did this course help you do?'),
              ),
              const SizedBox(height: 6),
              CheckboxListTile(
                value: spoilers,
                onChanged: (v) => setSheet(() => spoilers = v ?? false),
                contentPadding: EdgeInsets.zero,
                dense: true,
                controlAffinity: ListTileControlAffinity.leading,
                title: const Text('Contains spoilers',
                    style: TextStyle(fontSize: 12.5)),
              ),
              const SizedBox(height: 8),
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  onPressed: () => Navigator.pop(context, true),
                  child: Text(editing != null
                      ? 'Save changes'
                      : replyTo != null
                          ? 'Post reply'
                          : 'Post review'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
    if (ok == true && controller.text.trim().isNotEmpty) {
      final text = controller.text.trim();
      try {
        if (editing != null) {
          final updated = await Api.editReview(editing.id, text,
              containsSpoilers: spoilers);
          if (!mounted) return;
          setState(() {
            Review merge(Review row) => row.copyWith(
                  body: updated.body,
                  editedAt: updated.editedAt,
                  containsSpoilers: updated.containsSpoilers,
                );
            _reviews = _reviews.map((top) {
              if (top.id == editing.id) return merge(top);
              return top.copyWith(
                replies: top.replies
                    .map((r) => r.id == editing.id ? merge(r) : r)
                    .toList(),
              );
            }).toList();
          });
          _toast('Review updated');
        } else {
          final posted = await Api.postReview(c.id, text,
              parentId: replyTo?.id, containsSpoilers: spoilers);
          if (!mounted) return;
          setState(() {
            if (replyTo == null) {
              _reviews = [posted, ..._reviews];
              _reviewTotal += 1;
            } else {
              _reviews = _reviews.map((top) {
                if (top.id != replyTo.id) return top;
                return top.copyWith(
                  replies: [...top.replies, posted],
                  replyCount: top.replyCount + 1,
                );
              }).toList();
            }
          });
          _toast(replyTo == null ? 'Review posted' : 'Reply posted');
        }
      } catch (e) {
        _toast('$e');
      }
    }
    controller.dispose();
  }

  Future<void> _deleteReview(Review r, {String? parentId}) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        backgroundColor: AppColors.surface,
        title: Text(
            parentId == null ? 'Delete this review?' : 'Delete this reply?'),
        content: Text(
          parentId == null && r.replyCount > 0
              ? 'Its ${r.replyCount} ${r.replyCount == 1 ? 'reply' : 'replies'} go with it.'
              : 'This cannot be undone.',
          style: const TextStyle(fontSize: 12.5, color: AppColors.ink4),
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Cancel')),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await Api.deleteReview(r.id);
      if (!mounted) return;
      setState(() {
        if (parentId == null) {
          _reviews = _reviews.where((x) => x.id != r.id).toList();
          _reviewTotal = _reviewTotal > 0 ? _reviewTotal - 1 : 0;
        } else {
          _reviews = _reviews.map((top) {
            if (top.id != parentId) return top;
            return top.copyWith(
              replies: top.replies.where((x) => x.id != r.id).toList(),
              replyCount: top.replyCount > 0 ? top.replyCount - 1 : 0,
            );
          }).toList();
        }
      });
      _toast(parentId == null ? 'Review deleted' : 'Reply deleted');
    } catch (e) {
      _toast('$e');
    }
  }

  Future<void> _loadMoreReviews() async {
    final c = _course;
    if (c == null || _reviewsBusy) return;
    setState(() => _reviewsBusy = true);
    try {
      final page = await Api.listReviews(c.id,
          page: _reviewsExpanded ? _reviewPage + 1 : 1);
      if (!mounted) return;
      setState(() {
        final seen = _reviews.map((r) => r.id).toSet();
        _reviews = _reviewsExpanded
            ? [
                ..._reviews,
                ...page.reviews.where((r) => !seen.contains(r.id)),
              ]
            : page.reviews;
        _reviewTotal = page.total;
        _reviewPage = page.page;
        _reviewsExpanded = true;
        _reviewsBusy = false;
      });
    } catch (e) {
      if (mounted) {
        setState(() => _reviewsBusy = false);
        _toast('$e');
      }
    }
  }

  Future<void> _upvote(Review r) async {
    if (!await _requireAuth()) return;
    try {
      final res = await Api.upvoteReview(r.id);
      if (!mounted) return;
      setState(() {
        Review patch(Review row) => row.id == r.id
            ? row.copyWith(
                upvoted: res['upvoted'] == true,
                upvotes: (res['upvotes'] as num?)?.toInt() ?? row.upvotes,
              )
            : row;
        _reviews = _reviews
            .map((top) => patch(top).copyWith(
                  replies: top.replies.map(patch).toList(),
                ))
            .toList();
      });
    } catch (e) {
      _toast('$e');
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return const Scaffold(
        body: SafeArea(
          bottom: false,
          child: Center(child: CircularProgressIndicator()),
        ),
      );
    }
    final c = _course;
    if (_failed || c == null) {
      return Scaffold(
        body: SafeArea(
          bottom: false,
          child: Column(
            children: [
              const SyncourseHeader(title: 'Course', showBack: true),
              Expanded(
                child: StatusView(
                  icon: Icons.search_off,
                  title: 'We can’t find that course',
                  message:
                      'It may have been unpublished, or the link may be out of date.',
                  actionLabel: 'Browse the catalogue',
                  onAction: () =>
                      Navigator.pushReplacementNamed(context, '/browse'),
                ),
              ),
            ],
          ),
        ),
      );
    }

    final hasLessons = c.sections.any((s) => s.lessons.isNotEmpty);
    final first = _firstLesson(c);
    final curriculum = c.sections.where((s) => s.lessons.isNotEmpty).toList();
    final modules = _groupFiles(c.telegramFiles);
    final ratings = c.ratings ?? const <String, dynamic>{};
    final ratingAvg = (ratings['avg'] as num?)?.toDouble() ?? 0;
    final ratingCount = (ratings['count'] as num?)?.toInt() ?? 0;
    final distribution = ratings['distribution'] is Map
        ? Map<String, dynamic>.from(ratings['distribution'] as Map)
        : const <String, dynamic>{};
    final downloads = c.downloads;
    final totalDownloads = (downloads?['total'] as num?)?.toInt() ?? 0;
    final downloadLocked = _downloadLocked(c);

    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: RefreshIndicator(
          onRefresh: _load,
          color: AppColors.accent,
          backgroundColor: AppColors.surface,
          child: ListView(
            padding: const EdgeInsets.only(bottom: 40),
            children: [
              const SyncourseHeader(title: 'Course', showBack: true),
              StaffEditLink(
                href: adminEditHref(
                  '/admin/courses/edit?slug=${Uri.encodeQueryComponent(c.slug)}',
                  from: '/courses/${c.slug}',
                ),
              ),
              _Hero(
                course: c,
                firstLesson: first,
                hasLessons: hasLessons,
                saved: _saved,
                liked: _liked,
                likeCount: _likeCount,
                onStart: first == null
                    ? null
                    : () => Navigator.pushNamed(
                        context, '/courses/${c.slug}/lessons/${first.id}'),
                onDownload: () => _openDownloads(c, hasLessons),
                onAsk: () => Navigator.pushNamed(context, '/ask',
                    arguments: {'course': c.slug}),
                onSave: _toggleSave,
                onLike: _toggleLike,
                onList: _addToList,
                onShare: _share,
                previewUrl: c.previewVideoUrl,
                onPreview: c.previewVideoUrl == null
                    ? null
                    : () => _openUrl(c.previewVideoUrl!),
              ),
              const SizedBox(height: 18),
              _infoTable(c),
              if (downloadLocked)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
                  child: _accessPanel(c),
                ),
              if (_progress != null &&
                  ((_progress!['total'] as num?)?.toInt() ?? 0) > 0)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 20, 16, 0),
                  child: _ProgressCard(
                    progress: _progress!,
                    marking: _markingUnit,
                    slug: c.slug,
                    courseIsPremium: c.isPremium,
                    onToggle: _toggleUnit,
                    onIssue: _issueCertificate,
                    onToast: _toast,
                    onDownload: () => _openDownloads(c, hasLessons),
                    onPremium: () => Navigator.pushNamed(context, '/premium'),
                  ),
                ),
              if (curriculum.isNotEmpty) ...[
                SectionHead(
                  title: 'Curriculum · ${curriculum.length} '
                      '${curriculum.length == 1 ? 'module' : 'modules'}',
                  trailing: c.durationMin > 0
                      ? Text(
                          '${c.durationText} total',
                          style: const TextStyle(
                              fontSize: 10,
                              fontFamily: 'GeistMono',
                              color: AppColors.dim),
                        )
                      : null,
                ),
                for (var i = 0; i < curriculum.length; i++)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                    child: _CurriculumCard(
                      section: curriculum[i],
                      index: i + 1,
                      slug: c.slug,
                      open: _openSection == curriculum[i].id,
                      onToggle: () => setState(() => _openSection =
                          _openSection == curriculum[i].id
                              ? null
                              : curriculum[i].id),
                    ),
                  ),
              ],
              if (totalDownloads > 0) ...[
                const SectionHead(title: 'Downloads on Syncourse'),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: _DownloadsPanel(downloads: downloads!),
                ),
              ],
              if (modules.isNotEmpty) ...[
                SectionHead(
                  title: 'Course files',
                  subtitle: 'Delivered by @syncourse_bot straight to Telegram',
                  trailing: downloadLocked
                      ? const _PremiumBadge()
                      : TextButton.icon(
                          onPressed: () {
                            _toast(
                                'Opening Telegram — the bot will send everything');
                            _openUrl(_botLink('dl_${c.id}'));
                          },
                          icon: const Icon(Icons.download, size: 14),
                          label: const Text('Download all'),
                        ),
                ),
                if (downloadLocked)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
                    child: _LockedFilesPreview(
                      modules: modules,
                      expanded: _filesExpanded,
                      onToggle: () =>
                          setState(() => _filesExpanded = !_filesExpanded),
                    ),
                  )
                else ...[
                  for (final entry
                      in (_filesExpanded ? modules : modules.take(4).toList())
                          .asMap()
                          .entries)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
                      child: _FileModuleCard(
                        module: entry.value,
                        index: entry.key + 1,
                        onOpen: _openUrl,
                        onToast: _toast,
                      ),
                    ),
                  if (modules.length > 4)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
                      child: OutlinedButton.icon(
                        onPressed: () =>
                            setState(() => _filesExpanded = !_filesExpanded),
                        icon: Icon(
                          _filesExpanded
                              ? Icons.expand_less
                              : Icons.expand_more,
                          size: 16,
                        ),
                        label: Text(_filesExpanded
                            ? 'Show fewer modules'
                            : 'Show all ${modules.length} modules'),
                      ),
                    ),
                ],
              ],
              if (c.lecturers.isNotEmpty) ...[
                const SectionHead(title: 'Instructor'),
                for (final l in c.lecturers)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
                    child: _InstructorCard(
                      lecturer: l,
                      onTap: () =>
                          Navigator.pushNamed(context, '/lecturers/${l.slug}'),
                    ),
                  ),
              ] else if (c.lecturer != null) ...[
                const SectionHead(title: 'Instructor'),
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
                  child: _InstructorCard(
                    lecturer: c.lecturer!,
                    onTap: () => Navigator.pushNamed(
                        context, '/lecturers/${c.lecturer!.slug}'),
                  ),
                ),
              ],
              if (c.organization != null) ...[
                const SectionHead(title: 'Published by'),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: _PublisherCard(
                    organization: c.organization!,
                    onTap: () => Navigator.pushNamed(
                        context, '/organizations/${c.organization!['slug']}'),
                  ),
                ),
              ],
              const SizedBox(height: 22),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: _RatingsPanel(
                  avg: ratingAvg,
                  count: ratingCount,
                  distribution: distribution,
                  myRating: _myRating,
                  onRate: _rate,
                ),
              ),
              SectionHead(
                title: 'Reviews · $_reviewTotal',
                trailing: TextButton.icon(
                  onPressed: _writeReview,
                  icon: const Icon(Icons.rate_review_outlined, size: 14),
                  label: const Text('Write'),
                ),
              ),
              if (_reviews.isEmpty)
                const Padding(
                  padding: EdgeInsets.symmetric(horizontal: 16),
                  child: Text(
                    'No reviews yet — start the thread.',
                    style: TextStyle(fontSize: 12, color: AppColors.dim),
                  ),
                )
              else ...[
                for (final r in _reviews)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
                    child: _ReviewCard(
                      review: r,
                      onUpvote: () => _upvote(r),
                      onReply: () => _writeReview(replyTo: r),
                      onEdit: () => _writeReview(editing: r),
                      onDelete: () => _deleteReview(r),
                      onReplyUpvote: _upvote,
                      onReplyEdit: (reply) => _writeReview(editing: reply),
                      onReplyDelete: (reply) =>
                          _deleteReview(reply, parentId: r.id),
                    ),
                  ),
                if (_reviewTotal > _reviews.length || _reviewsExpanded)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
                    child: OutlinedButton(
                      onPressed: _reviewsBusy ? null : _loadMoreReviews,
                      child: Text(_reviewsBusy
                          ? 'Loading reviews…'
                          : _reviewsExpanded
                              ? 'Load more reviews (${_reviews.length} of $_reviewTotal)'
                              : 'Show all $_reviewTotal reviews'),
                    ),
                  ),
              ],
              if (_similar.isNotEmpty) ...[
                const SectionHead(title: 'More like this'),
                SizedBox(
                  height: 254,
                  child: ListView.separated(
                    scrollDirection: Axis.horizontal,
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    itemCount: _similar.length,
                    separatorBuilder: (_, __) => const SizedBox(width: 12),
                    itemBuilder: (_, i) => CoursePoster(course: _similar[i]),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Widget _infoTable(CourseDetail c) {
    final rows = <({String label, Widget value})>[];
    if ((c.prerequisites ?? '').isNotEmpty) {
      rows.add((
        label: 'PREREQUISITES',
        value: Text(c.prerequisites!,
            style: const TextStyle(fontSize: 12.5, color: AppColors.ink3)),
      ));
    }
    if (c.audience.isNotEmpty) {
      rows.add((
        label: 'TARGET AUDIENCE',
        value: Text(c.audience.join(', '),
            style: const TextStyle(fontSize: 12.5, color: AppColors.ink3)),
      ));
    }
    rows.add((
      label: 'TAGS',
      value: Wrap(
        spacing: 6,
        runSpacing: 6,
        children: [
          for (final t in c.tags)
            InkWell(
              onTap: () =>
                  Navigator.pushNamed(context, '/search', arguments: {'q': t}),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
                decoration: BoxDecoration(
                  color: AppColors.surfaceRaised,
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(t,
                    style:
                        const TextStyle(fontSize: 10.5, color: AppColors.ink3)),
              ),
            ),
          if (c.tags.isEmpty)
            const Text('—',
                style: TextStyle(fontSize: 12.5, color: AppColors.dim)),
        ],
      ),
    ));
    rows.add((
      label: 'DETAILS',
      value: Text(
        [
          c.level,
          c.language,
          if (c.durationMin > 0) c.durationText,
          if (c.lessonCount > 0)
            '${c.lessonCount} lesson${c.lessonCount == 1 ? '' : 's'}',
          '${_compact(c.enrollmentCount)} learners',
        ].join(' · '),
        style: const TextStyle(fontSize: 12.5, color: AppColors.ink3),
      ),
    ));
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16),
      child: Container(
        decoration: BoxDecoration(
          color: AppColors.surface,
          border: Border.all(color: AppColors.border),
          borderRadius: BorderRadius.circular(16),
        ),
        clipBehavior: Clip.antiAlias,
        child: Column(
          children: [
            for (var i = 0; i < rows.length; i++) ...[
              if (i > 0) const Divider(height: 1, color: AppColors.border),
              Padding(
                padding: const EdgeInsets.all(14),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    SizedBox(
                      width: 108,
                      child: Text(rows[i].label,
                          style: const TextStyle(
                              fontSize: 9,
                              fontWeight: FontWeight.w800,
                              letterSpacing: .8,
                              color: AppColors.dim)),
                    ),
                    Expanded(child: rows[i].value),
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _DownloadLabel extends StatelessWidget {
  const _DownloadLabel(this.text);
  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 7),
      child: Text(text,
          style: const TextStyle(
              fontSize: 9,
              fontWeight: FontWeight.w800,
              letterSpacing: 1,
              color: AppColors.dim)),
    );
  }
}

class _DownloadSheet extends StatelessWidget {
  const _DownloadSheet({
    required this.course,
    required this.modules,
    required this.curriculum,
    required this.locked,
    required this.lockedTitle,
    required this.lockedBody,
    required this.quotaLocked,
    required this.hasLessons,
    required this.onOpenBot,
    required this.onOffline,
    required this.onPremium,
    required this.onOpenLesson,
  });

  final CourseDetail course;
  final List<_Module> modules;
  final List<Section> curriculum;
  final bool locked, quotaLocked, hasLessons;
  final String lockedTitle, lockedBody;
  final void Function(String payload, String message) onOpenBot;
  final VoidCallback onOffline, onPremium;
  final ValueChanged<String> onOpenLesson;

  @override
  Widget build(BuildContext context) {
    final files = course.telegramFiles;
    return SafeArea(
      top: false,
      child: ConstrainedBox(
        constraints:
            BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * .88),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const SizedBox(height: 10),
            Container(
              width: 38,
              height: 4,
              decoration: BoxDecoration(
                color: AppColors.border,
                borderRadius: BorderRadius.circular(999),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 14, 12, 8),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text('Available downloads',
                            style: TextStyle(
                                fontSize: 19, fontWeight: FontWeight.w800)),
                        const SizedBox(height: 3),
                        Text(
                          locked
                              ? 'The module list is open. The files unlock with a '
                                  'purchase or an active Premium plan.'
                              : 'Delivered by @syncourse_bot to your Telegram chat. '
                                  'Pick a part or take the whole course.',
                          style: const TextStyle(
                              fontSize: 11, color: AppColors.dim),
                        ),
                      ],
                    ),
                  ),
                  IconButton(
                    onPressed: () => Navigator.pop(context),
                    icon: const Icon(Icons.close, size: 18),
                  ),
                ],
              ),
            ),
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(16, 4, 16, 24),
                child: locked
                    ? _lockedPanel(context)
                    : Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          _telegramRow(context),
                          if (hasLessons) ...[
                            const SizedBox(height: 8),
                            _offlineRow(),
                          ],
                          if (files.isNotEmpty) ...[
                            const SizedBox(height: 18),
                            const _DownloadLabel('LINKED FILES FROM TELEGRAM'),
                            for (final f in files) _fileRow(f),
                          ],
                          if (curriculum.isNotEmpty) ...[
                            const SizedBox(height: 18),
                            const _DownloadLabel('CURRICULUM'),
                            for (var i = 0; i < curriculum.length; i++)
                              _moduleBlock(i),
                          ],
                          if (files.isEmpty && curriculum.isEmpty)
                            const Padding(
                              padding: EdgeInsets.only(top: 18),
                              child: Text(
                                'No files are attached yet. Check back once the course is published.',
                                style: TextStyle(
                                    fontSize: 12.5, color: AppColors.dim),
                              ),
                            ),
                        ],
                      ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _lockedPanel(BuildContext context) {
    final fileCount = course.telegramFiles.length;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 24),
      decoration: BoxDecoration(
        color: AppColors.surfaceSunk,
        border: Border.all(color: AppColors.border),
        borderRadius: BorderRadius.circular(16),
      ),
      child: Column(
        children: [
          Icon(quotaLocked ? Icons.hourglass_bottom : Icons.lock_outline,
              size: 26, color: AppColors.accent),
          const SizedBox(height: 10),
          Text(lockedTitle,
              textAlign: TextAlign.center,
              style:
                  const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
          const SizedBox(height: 6),
          Text(
            lockedBody,
            textAlign: TextAlign.center,
            style: const TextStyle(
                fontSize: 12.5, height: 1.5, color: AppColors.dim),
          ),
          const SizedBox(height: 8),
          Text(
            '$fileCount file${fileCount == 1 ? '' : 's'} in '
            '${modules.length} module${modules.length == 1 ? '' : 's'}. Your '
            'saved courses and progress stay free.',
            textAlign: TextAlign.center,
            style: const TextStyle(
                fontSize: 11.5, height: 1.5, color: AppColors.dim),
          ),
          const SizedBox(height: 16),
          FilledButton.icon(
            onPressed: quotaLocked ? () => Navigator.pop(context) : onPremium,
            icon: Icon(
                quotaLocked ? Icons.tune : Icons.workspace_premium_outlined,
                size: 16),
            label: Text(quotaLocked
                ? 'Choose a rental or purchase'
                : 'See what Premium includes'),
          ),
        ],
      ),
    );
  }

  Widget _telegramRow(BuildContext context) {
    return InkWell(
      onTap: () => onOpenBot(
          'dl_${course.id}', 'Opening Telegram — the bot will send everything'),
      borderRadius: BorderRadius.circular(14),
      child: Container(
        padding: const EdgeInsets.all(13),
        decoration: BoxDecoration(
          color: AppColors.accentSoft,
          border: Border.all(color: AppColors.accent.withValues(alpha: .35)),
          borderRadius: BorderRadius.circular(14),
        ),
        child: Row(
          children: [
            const Icon(Icons.send_outlined, size: 16, color: AppColors.accent),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('Get this course via Telegram',
                      style:
                          TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                  Text(
                    '${course.telegramFiles.length} files · ${modules.length} modules · sent straight to your chat',
                    style:
                        const TextStyle(fontSize: 10.5, color: AppColors.dim),
                  ),
                ],
              ),
            ),
            const Icon(Icons.chevron_right, size: 18, color: AppColors.dim),
          ],
        ),
      ),
    );
  }

  Widget _offlineRow() {
    return InkWell(
      onTap: onOffline,
      borderRadius: BorderRadius.circular(14),
      child: Container(
        padding: const EdgeInsets.all(13),
        decoration: BoxDecoration(
          color: AppColors.surfaceSunk,
          border: Border.all(color: AppColors.border),
          borderRadius: BorderRadius.circular(14),
        ),
        child: Row(
          children: [
            const Icon(Icons.download_for_offline_outlined,
                size: 18, color: AppColors.ink3),
            const SizedBox(width: 10),
            const Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Save for offline',
                      style:
                          TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                  Text('Keep this course on the device for the commute.',
                      style: TextStyle(fontSize: 10.5, color: AppColors.dim)),
                ],
              ),
            ),
            const Icon(Icons.chevron_right, size: 18, color: AppColors.dim),
          ],
        ),
      ),
    );
  }

  Widget _fileRow(TelegramFile f) {
    final title = _mediaTitle(
      f,
      f.moduleTitle == null
          ? 'Part ${f.partIndex}'
          : '${f.moduleTitle} · Part ${f.partIndex}',
    );
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          InkWell(
            onTap: () => onOpenBot(
                'dlf_${f.id}', 'Opening Telegram — part ${f.partIndex}'),
            borderRadius: BorderRadius.circular(12),
            child: Container(
              padding: const EdgeInsets.all(11),
              decoration: BoxDecoration(
                color: AppColors.surfaceSunk,
                border: Border.all(color: AppColors.border),
                borderRadius: BorderRadius.circular(12),
              ),
              child: Row(
                children: [
                  const Icon(Icons.download_outlined,
                      size: 15, color: AppColors.accent),
                  const SizedBox(width: 9),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                                fontSize: 12.5, fontWeight: FontWeight.w600)),
                        Text(
                          '${f.moduleTitle == null ? '' : '${f.moduleTitle} · '}'
                          '${_bytesLabel(f.fileSizeMb)}',
                          style: const TextStyle(
                              fontSize: 10, color: AppColors.dim),
                        ),
                        if (f.fileName != null &&
                            f.fileName!.isNotEmpty &&
                            !_isOpaqueFileName(f.fileName!) &&
                            f.fileName != title)
                          Text(f.fileName!,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                  fontSize: 9,
                                  color: AppColors.dim,
                                  fontFamily: 'GeistMono')),
                      ],
                    ),
                  ),
                  const Icon(Icons.chevron_right,
                      size: 16, color: AppColors.dim),
                ],
              ),
            ),
          ),
          if (f.manifest != null) _ArchivePreview(manifest: f.manifest!),
        ],
      ),
    );
  }

  Widget _moduleBlock(int index) {
    final module = curriculum[index];
    final firstLesson = module.lessons.isEmpty ? null : module.lessons.first;
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.all(11),
            decoration: BoxDecoration(
              color: AppColors.accentSoft,
              border: Border.all(color: AppColors.accent.withValues(alpha: .3)),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Row(
              children: [
                const Icon(Icons.download_outlined,
                    size: 15, color: AppColors.accent),
                const SizedBox(width: 9),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Module ${index + 1} — ${module.title}',
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                              fontSize: 12.5, fontWeight: FontWeight.w700)),
                      Text(
                          '${module.lessons.length} lesson${module.lessons.length == 1 ? '' : 's'}',
                          style: const TextStyle(
                              fontSize: 10, color: AppColors.dim)),
                    ],
                  ),
                ),
                if (firstLesson != null)
                  TextButton(
                    onPressed: () => onOpenLesson(firstLesson.id),
                    child: const Text('Open module'),
                  ),
              ],
            ),
          ),
          for (final l in module.lessons)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: InkWell(
                onTap: () => onOpenLesson(l.id),
                borderRadius: BorderRadius.circular(10),
                child: Container(
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    color: AppColors.surfaceSunk,
                    border: Border.all(color: AppColors.border),
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Row(
                    children: [
                      const Icon(Icons.download_outlined,
                          size: 14, color: AppColors.accent),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(l.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(fontSize: 12)),
                      ),
                      Text(_durationLabel(l.durationSec),
                          style: const TextStyle(
                              fontSize: 9.5, color: AppColors.dim)),
                      if (course.isPremium) ...[
                        const SizedBox(width: 6),
                        const Text('PREMIUM',
                            style: TextStyle(
                                fontSize: 7.5,
                                fontWeight: FontWeight.w800,
                                letterSpacing: .5,
                                color: AppColors.accent)),
                      ],
                      const Icon(Icons.chevron_right,
                          size: 15, color: AppColors.dim),
                    ],
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

String _durationLabel(int sec) {
  if (sec <= 0) return '';
  final m = sec ~/ 60;
  final s = sec % 60;
  return '$m:${s.toString().padLeft(2, '0')}';
}

/// The web's `ArchivePreview`: a table of contents the guard produced without
/// extracting anything, so "what am I downloading?" is answerable before the tap.
class _ArchivePreview extends StatefulWidget {
  const _ArchivePreview({required this.manifest});
  final ArchiveManifest manifest;

  @override
  State<_ArchivePreview> createState() => _ArchivePreviewState();
}

class _ArchivePreviewState extends State<_ArchivePreview> {
  bool _open = false;

  @override
  Widget build(BuildContext context) {
    final m = widget.manifest;
    final kinds =
        m.kinds.take(4).map((k) => '${k.count} ${k.label}').join(' · ');
    return Container(
      margin: const EdgeInsets.only(top: 6, left: 8),
      decoration: BoxDecoration(
        color: AppColors.surfaceSunk,
        border: Border.all(color: AppColors.border),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Column(
        children: [
          InkWell(
            onTap: () => setState(() => _open = !_open),
            borderRadius: BorderRadius.circular(10),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
              child: Row(
                children: [
                  const Icon(Icons.folder_zip_outlined,
                      size: 13, color: AppColors.dim),
                  const SizedBox(width: 7),
                  Expanded(
                    child: Text.rich(
                      TextSpan(children: [
                        const TextSpan(
                            text: "What's inside — ",
                            style: TextStyle(fontWeight: FontWeight.w700)),
                        TextSpan(
                            text:
                                '${m.entryCount} files · ${_fileBytes(m.totalBytes)}'
                                '${kinds.isEmpty ? '' : ' · $kinds'}'),
                      ]),
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                          fontSize: 10.5, color: AppColors.ink4),
                    ),
                  ),
                  Icon(_open ? Icons.expand_less : Icons.chevron_right,
                      size: 15, color: AppColors.dim),
                ],
              ),
            ),
          ),
          if (_open) ...[
            const Divider(height: 1, color: AppColors.border),
            Padding(
              padding: const EdgeInsets.fromLTRB(10, 7, 10, 9),
              child: Column(
                children: [
                  for (final e in m.entries)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 4),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text(e.name,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                    fontSize: 10, color: AppColors.ink3)),
                          ),
                          const SizedBox(width: 8),
                          Text('${e.kind} · ${_fileBytes(e.size)}',
                              style: const TextStyle(
                                  fontSize: 9, color: AppColors.dim)),
                        ],
                      ),
                    ),
                  if (m.truncated)
                    Align(
                      alignment: Alignment.centerLeft,
                      child: Text(
                          'Showing the first ${m.entries.length} of ${m.entryCount} entries.',
                          style: const TextStyle(
                              fontSize: 9.5, color: AppColors.dim)),
                    ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _Hero extends StatelessWidget {
  const _Hero({
    required this.course,
    required this.firstLesson,
    required this.hasLessons,
    required this.saved,
    required this.liked,
    required this.likeCount,
    required this.onStart,
    required this.onDownload,
    required this.onAsk,
    required this.onSave,
    required this.onLike,
    required this.onList,
    required this.onShare,
    required this.onPreview,
    this.previewUrl,
  });

  final CourseDetail course;
  final LessonLite? firstLesson;
  final bool hasLessons, saved, liked;
  final int likeCount;
  final VoidCallback? onStart, onPreview;
  final VoidCallback onDownload, onAsk, onSave, onLike, onList, onShare;
  final String? previewUrl;

  @override
  Widget build(BuildContext context) {
    return ClipRRect(
      borderRadius: const BorderRadius.vertical(bottom: Radius.circular(20)),
      child: Stack(
        children: [
          CoverPlate(
            seed: course.slug,
            imageUrl: course.bannerUrl ?? course.thumbnailUrl,
            height: 430,
            radius: 0,
            glyph: '🎓',
          ),
          const Positioned.fill(
            child: DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: [Color(0x33000000), Color(0xFA0E0E0D)],
                  stops: [.0, .78],
                ),
              ),
            ),
          ),
          Positioned(
            left: 18,
            right: 18,
            bottom: 16,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (course.isNew) ...[
                  Container(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                    decoration: BoxDecoration(
                      color: AppColors.success,
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: const Text('NEW',
                        style: TextStyle(
                            fontSize: 9,
                            fontWeight: FontWeight.w800,
                            letterSpacing: .4,
                            color: Color(0xFF10231A))),
                  ),
                  const SizedBox(height: 6),
                ],
                Text(
                  '${course.categoryNames.isEmpty ? 'COURSE' : course.categoryNames.join(' · ').toUpperCase()} · ${course.level.toUpperCase()}',
                  style: const TextStyle(
                      fontSize: 9,
                      fontWeight: FontWeight.w800,
                      letterSpacing: 1.1,
                      color: AppColors.accent),
                ),
                const SizedBox(height: 7),
                Text(course.title,
                    style: const TextStyle(
                        fontSize: 31,
                        height: 1.04,
                        fontWeight: FontWeight.w900,
                        letterSpacing: -1.2,
                        color: Colors.white)),
                if (course.description.isNotEmpty) ...[
                  const SizedBox(height: 9),
                  Text(
                    course.description,
                    maxLines: 3,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                        fontSize: 12.5, height: 1.5, color: AppColors.ink3),
                  ),
                ],
                const SizedBox(height: 10),
                Wrap(
                  spacing: 12,
                  runSpacing: 6,
                  children: [
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const Icon(Icons.star,
                            size: 13, color: AppColors.accent),
                        const SizedBox(width: 3),
                        Text(
                          course.ratingCount > 0
                              ? '${course.ratingAvg.toStringAsFixed(1)} · ${_compact(course.ratingCount)} ratings'
                              : 'Not yet rated',
                          style: const TextStyle(
                              fontSize: 11, color: AppColors.ink3),
                        ),
                      ],
                    ),
                    if (course.durationMin > 0)
                      Text(course.durationText,
                          style: const TextStyle(
                              fontSize: 11, color: AppColors.ink3)),
                    if (course.lessonCount > 0)
                      Text(
                          '${course.lessonCount} lesson${course.lessonCount == 1 ? '' : 's'}',
                          style: const TextStyle(
                              fontSize: 11, color: AppColors.ink3)),
                    Text(course.language,
                        style: const TextStyle(
                            fontSize: 11, color: AppColors.ink3)),
                    if (course.isPremium)
                      Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 7, vertical: 2),
                        decoration: BoxDecoration(
                          color: AppColors.accentSoft,
                          borderRadius: BorderRadius.circular(5),
                        ),
                        child: const Text('PREMIUM',
                            style: TextStyle(
                                fontSize: 8.5,
                                fontWeight: FontWeight.w800,
                                letterSpacing: .6,
                                color: AppColors.accent)),
                      ),
                  ],
                ),
                const SizedBox(height: 14),
                Row(
                  children: [
                    if (onStart != null) ...[
                      Expanded(
                        child: FilledButton.icon(
                          onPressed: onStart,
                          icon: const Icon(Icons.play_arrow, size: 18),
                          label: const Text('Start course'),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: FilledButton.tonalIcon(
                          onPressed: onDownload,
                          icon: const Icon(Icons.download, size: 17),
                          label: const Text('Download'),
                        ),
                      ),
                    ] else
                      Expanded(
                        child: FilledButton.icon(
                          onPressed: onDownload,
                          icon: const Icon(Icons.download, size: 17),
                          label: const Text('Download course'),
                        ),
                      ),
                    if (onPreview != null)
                      Padding(
                        padding: const EdgeInsets.only(left: 8),
                        child: IconButton.filledTonal(
                          tooltip: 'Preview',
                          onPressed: onPreview,
                          icon: const Icon(Icons.smart_display_outlined,
                              size: 19),
                        ),
                      ),
                  ],
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    _HeroChip(
                      icon: saved ? Icons.bookmark : Icons.bookmark_border,
                      label: 'Save',
                      active: saved,
                      onTap: onSave,
                    ),
                    _HeroChip(
                      icon: Icons.playlist_add,
                      label: 'List',
                      onTap: onList,
                    ),
                    _HeroChip(
                      icon: liked ? Icons.favorite : Icons.favorite_border,
                      label: likeCount > 0 ? 'Like $likeCount' : 'Like',
                      active: liked,
                      onTap: onLike,
                    ),
                    _HeroChip(
                      icon: Icons.auto_awesome,
                      label: 'Ask about this',
                      onTap: onAsk,
                    ),
                    _HeroChip(
                      icon: Icons.share_outlined,
                      label: 'Share',
                      onTap: onShare,
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _HeroChip extends StatelessWidget {
  const _HeroChip({
    required this.icon,
    required this.label,
    required this.onTap,
    this.active = false,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool active;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        decoration: BoxDecoration(
          color: Colors.black.withValues(alpha: .35),
          borderRadius: BorderRadius.circular(999),
          border:
              Border.all(color: active ? AppColors.accent : AppColors.hairline),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon,
                size: 12, color: active ? AppColors.accent : AppColors.ink3),
            const SizedBox(width: 5),
            Text(label,
                style: TextStyle(
                    fontSize: 10.5,
                    color: active ? AppColors.accent : AppColors.ink3)),
          ],
        ),
      ),
    );
  }
}

class _CurriculumCard extends StatelessWidget {
  const _CurriculumCard({
    required this.section,
    required this.index,
    required this.slug,
    required this.open,
    required this.onToggle,
  });

  final Section section;
  final int index;
  final String slug;
  final bool open;
  final VoidCallback onToggle;

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.border),
        borderRadius: BorderRadius.circular(14),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        children: [
          InkWell(
            onTap: onToggle,
            child: Padding(
              padding: const EdgeInsets.all(13),
              child: Row(
                children: [
                  Text('${index.toString().padLeft(2, '0')}',
                      style: const TextStyle(
                          fontSize: 10,
                          fontWeight: FontWeight.w800,
                          letterSpacing: .8,
                          color: AppColors.accent)),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(section.title,
                        style: const TextStyle(
                            fontSize: 13.5,
                            fontWeight: FontWeight.w700,
                            color: AppColors.ink1)),
                  ),
                  Text(
                      '${section.lessons.length} lesson${section.lessons.length == 1 ? '' : 's'}',
                      style: const TextStyle(
                          fontSize: 10.5, color: AppColors.dim)),
                  const SizedBox(width: 6),
                  Icon(open ? Icons.expand_less : Icons.expand_more,
                      size: 18, color: AppColors.dim),
                ],
              ),
            ),
          ),
          if (open)
            for (final l in section.lessons)
              InkWell(
                onTap: () => Navigator.pushNamed(
                    context, '/courses/$slug/lessons/${l.id}'),
                child: Container(
                  padding: const EdgeInsets.fromLTRB(13, 10, 13, 10),
                  decoration: const BoxDecoration(
                    border: Border(top: BorderSide(color: AppColors.border)),
                  ),
                  child: Row(
                    children: [
                      Text(
                          l.isPreview
                              ? '▶'
                              : '${l.orderIndex + 1}'.padLeft(2, '0'),
                          style: const TextStyle(
                              fontSize: 10.5, color: AppColors.dim)),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Text(l.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                                fontSize: 12.5, color: AppColors.ink2)),
                      ),
                      Text(l.durationText,
                          style: const TextStyle(
                              fontSize: 10.5, color: AppColors.dim)),
                    ],
                  ),
                ),
              ),
        ],
      ),
    );
  }
}

class _DownloadsPanel extends StatelessWidget {
  const _DownloadsPanel({required this.downloads});

  final Map<String, dynamic> downloads;

  @override
  Widget build(BuildContext context) {
    final stats = [
      ('TOTAL', downloads['total'] ?? 0),
      ('LAST 30 DAYS', downloads['last30'] ?? 0),
      ('LAST 7 DAYS', downloads['last7'] ?? 0),
      ('TODAY', downloads['today'] ?? 0),
    ];
    return Container(
      padding: const EdgeInsets.all(15),
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.border),
        borderRadius: BorderRadius.circular(16),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Wrap(
            spacing: 26,
            runSpacing: 12,
            children: [
              for (final s in stats)
                Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('${s.$2}',
                        style: const TextStyle(
                            fontSize: 20,
                            fontWeight: FontWeight.w800,
                            color: AppColors.text)),
                    Text(s.$1,
                        style: const TextStyle(
                            fontSize: 8.5,
                            letterSpacing: .7,
                            color: AppColors.dim)),
                  ],
                ),
            ],
          ),
          const SizedBox(height: 14),
          SizedBox(
            height: 34,
            width: double.infinity,
            child: _Sparkline(
              values: ((downloads['sparkline'] as List?) ?? const [])
                  .map((e) => (e as num?)?.toDouble() ?? 0)
                  .toList(),
            ),
          ),
          const SizedBox(height: 5),
          const Text('LAST 14 DAYS',
              style: TextStyle(
                  fontSize: 8.5, letterSpacing: .7, color: AppColors.dim)),
        ],
      ),
    );
  }
}

class _Sparkline extends StatelessWidget {
  const _Sparkline({required this.values});
  final List<double> values;

  @override
  Widget build(BuildContext context) {
    if (values.length < 2) {
      return const Align(
        alignment: Alignment.centerLeft,
        child: Text('No recent download activity.',
            style: TextStyle(fontSize: 9, color: AppColors.dim)),
      );
    }
    return CustomPaint(
      painter: _SparklinePainter(values),
      size: Size.infinite,
    );
  }
}

class _SparklinePainter extends CustomPainter {
  _SparklinePainter(this.values);
  final List<double> values;

  @override
  void paint(Canvas canvas, Size size) {
    final max = values.fold<double>(1, (a, b) => b > a ? b : a);
    final dx =
        values.length == 1 ? size.width : size.width / (values.length - 1);
    final points = <Offset>[
      for (var i = 0; i < values.length; i++)
        Offset(i * dx, size.height - (values[i] / max) * (size.height - 4) - 2),
    ];
    final line = Path()..moveTo(points.first.dx, points.first.dy);
    for (final p in points.skip(1)) {
      line.lineTo(p.dx, p.dy);
    }
    final fill = Path.from(line)
      ..lineTo(size.width, size.height)
      ..lineTo(0, size.height)
      ..close();
    canvas.drawPath(
      fill,
      Paint()..color = AppColors.accent.withValues(alpha: .12),
    );
    canvas.drawPath(
      line,
      Paint()
        ..color = AppColors.accent
        ..strokeWidth = 1.8
        ..style = PaintingStyle.stroke
        ..strokeJoin = StrokeJoin.round
        ..strokeCap = StrokeCap.round,
    );
  }

  @override
  bool shouldRepaint(covariant _SparklinePainter old) => old.values != values;
}

class _PremiumBadge extends StatelessWidget {
  const _PremiumBadge();

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        color: AppColors.accentSoft,
        borderRadius: BorderRadius.circular(999),
      ),
      child: const Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.workspace_premium_outlined,
              size: 11, color: AppColors.accent),
          SizedBox(width: 4),
          Text('PREMIUM',
              style: TextStyle(
                  fontSize: 8.5,
                  fontWeight: FontWeight.w800,
                  letterSpacing: .6,
                  color: AppColors.accent)),
        ],
      ),
    );
  }
}

class _LockedFilesPreview extends StatelessWidget {
  const _LockedFilesPreview({
    required this.modules,
    required this.expanded,
    required this.onToggle,
  });

  final List<_Module> modules;
  final bool expanded;
  final VoidCallback onToggle;

  String _manifestLine(ArchiveManifest? m) {
    if (m == null || m.entryCount == 0) return '';
    final kinds =
        m.kinds.take(3).map((k) => '${k.count} ${k.label}').join(' · ');
    return '${m.entryCount} files · ${_fileBytes(m.totalBytes)}'
        '${kinds.isEmpty ? '' : ' · $kinds'}';
  }

  ArchiveManifest? _firstManifest(_Module module) {
    for (final f in module.files) {
      final m = f.manifest;
      if (m != null) return m;
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final shown = expanded ? modules : modules.take(4).toList();
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 8),
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.border),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.lock_outline, size: 14, color: AppColors.accent),
              const SizedBox(width: 6),
              const Expanded(
                child: Text("What's inside",
                    style:
                        TextStyle(fontSize: 13, fontWeight: FontWeight.w800)),
              ),
              Text(
                '${modules.length} module${modules.length == 1 ? '' : 's'}',
                style: const TextStyle(fontSize: 10.5, color: AppColors.dim),
              ),
            ],
          ),
          const SizedBox(height: 6),
          for (var i = 0; i < shown.length; i++)
            _row(i + 1, shown[i], _manifestLine(_firstManifest(shown[i]))),
          if (modules.length > 4)
            SizedBox(
              width: double.infinity,
              child: TextButton.icon(
                onPressed: onToggle,
                icon: Icon(expanded ? Icons.expand_less : Icons.expand_more,
                    size: 16),
                label: Text(expanded
                    ? 'Show fewer modules'
                    : 'Show all ${modules.length} modules'),
              ),
            ),
        ],
      ),
    );
  }

  Widget _row(int index, _Module module, String manifest) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 7),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 24,
            child: Text(index.toString().padLeft(2, '0'),
                style: const TextStyle(
                    fontSize: 10,
                    fontFamily: 'GeistMono',
                    color: AppColors.dim)),
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(module.title ?? 'Course archive',
                    style: const TextStyle(
                        fontSize: 12.5, fontWeight: FontWeight.w700)),
                const SizedBox(height: 2),
                Text(
                  '${module.files.length} part${module.files.length == 1 ? '' : 's'}'
                  '${module.sizeMb > 0 ? ' · ${_bytesLabel(module.sizeMb)}' : ''}',
                  style: const TextStyle(fontSize: 10.5, color: AppColors.dim),
                ),
                if (manifest.isNotEmpty)
                  Text(manifest,
                      style: const TextStyle(
                          fontSize: 10, height: 1.4, color: AppColors.muted)),
              ],
            ),
          ),
          Container(
            margin: const EdgeInsets.only(left: 6),
            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
            decoration: BoxDecoration(
              color: AppColors.accentSoft,
              borderRadius: BorderRadius.circular(999),
            ),
            child: const Text('LOCKED',
                style: TextStyle(
                    fontSize: 8,
                    fontWeight: FontWeight.w800,
                    letterSpacing: .4,
                    color: AppColors.accent)),
          ),
        ],
      ),
    );
  }
}

class _FileModuleCard extends StatelessWidget {
  const _FileModuleCard({
    required this.module,
    required this.index,
    required this.onOpen,
    required this.onToast,
  });

  final _Module module;
  final int index;
  final ValueChanged<String> onOpen;
  final ValueChanged<String> onToast;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.border),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text('${index.toString().padLeft(2, '0')}',
                  style: const TextStyle(
                      fontSize: 10,
                      fontWeight: FontWeight.w800,
                      color: AppColors.accent)),
              const SizedBox(width: 8),
              Expanded(
                child: Text(module.title ?? 'Course archive',
                    style: const TextStyle(
                        fontSize: 13.5, fontWeight: FontWeight.w700)),
              ),
              Text(
                '${module.files.length} part${module.files.length == 1 ? '' : 's'}'
                '${module.sizeMb > 0 ? ' · ${module.sizeMb.toStringAsFixed(0)} MB' : ''}',
                style: const TextStyle(fontSize: 10, color: AppColors.dim),
              ),
            ],
          ),
          const SizedBox(height: 8),
          for (final f in module.files)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Row(
                children: [
                  SizedBox(
                    width: 22,
                    child: Text('${f.partIndex}'.padLeft(2, '0'),
                        style: const TextStyle(
                            fontSize: 10.5, color: AppColors.dim)),
                  ),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          _mediaTitle(f, 'Part ${f.partIndex}'),
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                              fontSize: 12, color: AppColors.ink2),
                        ),
                        Text(_bytesLabel(f.fileSizeMb),
                            style: const TextStyle(
                                fontSize: 9.5, color: AppColors.dim)),
                      ],
                    ),
                  ),
                  TextButton(
                    onPressed: () {
                      onToast('Opening Telegram — part ${f.partIndex}');
                      onOpen(_botLink('dlf_${f.id}'));
                    },
                    child: const Text('Get'),
                  ),
                ],
              ),
            ),
          if (module.files.length > 1)
            Align(
              alignment: Alignment.centerRight,
              child: TextButton.icon(
                onPressed: () {
                  onToast(
                      'Opening Telegram — all ${module.files.length} parts');
                  onOpen(_botLink('dlmod_${module.files.first.id}'));
                },
                icon: const Icon(Icons.download, size: 13),
                label: const Text('All parts'),
              ),
            ),
        ],
      ),
    );
  }
}

class _InstructorCard extends StatelessWidget {
  const _InstructorCard({required this.lecturer, required this.onTap});

  final LecturerLite lecturer;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(14),
      child: Container(
        padding: const EdgeInsets.all(13),
        decoration: BoxDecoration(
          color: AppColors.surface,
          border: Border.all(color: AppColors.border),
          borderRadius: BorderRadius.circular(14),
        ),
        child: Row(
          children: [
            CoverPlate(
              seed: lecturer.name,
              imageUrl: lecturer.photoUrl,
              width: 46,
              height: 46,
              radius: 23,
              glyph:
                  lecturer.name.isEmpty ? '?' : lecturer.name[0].toUpperCase(),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(lecturer.name,
                      style: const TextStyle(
                          fontSize: 13.5, fontWeight: FontWeight.w700)),
                  const SizedBox(height: 2),
                  Text(
                    (lecturer.credentials ?? '').isNotEmpty
                        ? lecturer.credentials!
                        : 'Instructor',
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontSize: 11, color: AppColors.dim),
                  ),
                ],
              ),
            ),
            const Icon(Icons.chevron_right, size: 18, color: AppColors.dim),
          ],
        ),
      ),
    );
  }
}

class _PublisherCard extends StatelessWidget {
  const _PublisherCard({required this.organization, required this.onTap});

  final Map<String, dynamic> organization;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final name = organization['name'] as String? ?? '';
    final subscribers = (organization['subscribers'] as num?)?.toInt() ?? 0;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(14),
      child: Container(
        padding: const EdgeInsets.all(13),
        decoration: BoxDecoration(
          color: AppColors.surface,
          border: Border.all(color: AppColors.border),
          borderRadius: BorderRadius.circular(14),
        ),
        child: Row(
          children: [
            CoverPlate(
              seed: name,
              imageUrl: organization['logoUrl'] as String?,
              width: 42,
              height: 42,
              radius: 10,
              glyph: '🏛️',
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(name,
                      style: const TextStyle(
                          fontSize: 13.5, fontWeight: FontWeight.w700)),
                  const SizedBox(height: 2),
                  Text('Publisher · ${_compact(subscribers)} learners',
                      style:
                          const TextStyle(fontSize: 11, color: AppColors.dim)),
                ],
              ),
            ),
            const Icon(Icons.chevron_right, size: 18, color: AppColors.dim),
          ],
        ),
      ),
    );
  }
}

class _RatingsPanel extends StatelessWidget {
  const _RatingsPanel({
    required this.avg,
    required this.count,
    required this.distribution,
    required this.myRating,
    required this.onRate,
  });

  final double avg;
  final int count;
  final Map<String, dynamic> distribution;
  final int myRating;
  final ValueChanged<int> onRate;

  int _votes(int stars) => (distribution['$stars'] as num?)?.toInt() ?? 0;

  @override
  Widget build(BuildContext context) {
    final maxVotes =
        [5, 4, 3, 2, 1].map(_votes).fold<int>(1, (a, b) => b > a ? b : a);
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.border),
        borderRadius: BorderRadius.circular(16),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('HOW IT’S RATED',
              style: TextStyle(
                  fontSize: 9,
                  fontWeight: FontWeight.w800,
                  letterSpacing: 1,
                  color: AppColors.accent)),
          const SizedBox(height: 8),
          Row(
            crossAxisAlignment: CrossAxisAlignment.baseline,
            textBaseline: TextBaseline.alphabetic,
            children: [
              Text(avg.toStringAsFixed(1),
                  style: const TextStyle(
                      fontSize: 36,
                      height: 1,
                      fontWeight: FontWeight.w900,
                      color: AppColors.text)),
              const SizedBox(width: 6),
              const Text('/ 5',
                  style: TextStyle(fontSize: 13, color: AppColors.dim)),
            ],
          ),
          const SizedBox(height: 4),
          Text('Overall rating · ${_compact(count)} votes',
              style: const TextStyle(fontSize: 11, color: AppColors.dim)),
          if (count > 0) ...[
            const SizedBox(height: 12),
            for (final stars in [5, 4, 3, 2, 1])
              Padding(
                padding: const EdgeInsets.only(bottom: 5),
                child: Row(
                  children: [
                    SizedBox(
                      width: 18,
                      child: Text('$stars★',
                          style: const TextStyle(
                              fontSize: 10, color: AppColors.dim)),
                    ),
                    Expanded(
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(999),
                        child: LinearProgressIndicator(
                          value: _votes(stars) / maxVotes,
                          minHeight: 6,
                          backgroundColor: AppColors.surfaceRaised,
                          valueColor: const AlwaysStoppedAnimation<Color>(
                              AppColors.accent),
                        ),
                      ),
                    ),
                    SizedBox(
                      width: 34,
                      child: Text('${_votes(stars)}',
                          textAlign: TextAlign.right,
                          style: const TextStyle(
                              fontSize: 10, color: AppColors.dim)),
                    ),
                  ],
                ),
              ),
          ],
          const SizedBox(height: 12),
          Row(
            children: [
              const Text('Your rating',
                  style: TextStyle(fontSize: 11.5, color: AppColors.ink4)),
              const SizedBox(width: 10),
              for (var i = 1; i <= 5; i++)
                GestureDetector(
                  onTap: () => onRate(i),
                  child: Padding(
                    padding: const EdgeInsets.only(right: 3),
                    child: Icon(
                      i <= myRating ? Icons.star : Icons.star_border,
                      size: 23,
                      color: AppColors.accent,
                    ),
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }
}

class _ReviewCard extends StatefulWidget {
  const _ReviewCard({
    required this.review,
    required this.onUpvote,
    required this.onReply,
    required this.onEdit,
    required this.onDelete,
    required this.onReplyUpvote,
    required this.onReplyEdit,
    required this.onReplyDelete,
  });

  final Review review;
  final VoidCallback onUpvote, onReply, onEdit, onDelete;
  final ValueChanged<Review> onReplyUpvote, onReplyEdit, onReplyDelete;

  @override
  State<_ReviewCard> createState() => _ReviewCardState();
}

class _ReviewCardState extends State<_ReviewCard> {
  bool _showSpoiler = false;

  @override
  Widget build(BuildContext context) {
    final review = widget.review;
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.border),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _ReviewHead(review: review),
          if ((review.body ?? '').isNotEmpty) ...[
            const SizedBox(height: 9),
            if (review.containsSpoilers && !_showSpoiler)
              TextButton.icon(
                onPressed: () => setState(() => _showSpoiler = true),
                icon: const Icon(Icons.visibility_off_outlined, size: 14),
                label: const Text('May contain spoilers — show review',
                    style: TextStyle(fontSize: 11.5)),
              )
            else
              Text(review.body!,
                  style: const TextStyle(
                      fontSize: 12.5, height: 1.6, color: AppColors.ink2)),
          ],
          const SizedBox(height: 6),
          Row(
            children: [
              TextButton.icon(
                onPressed: widget.onUpvote,
                style: TextButton.styleFrom(
                    padding: EdgeInsets.zero, minimumSize: const Size(0, 30)),
                icon: Icon(
                  review.upvoted ? Icons.thumb_up : Icons.thumb_up_outlined,
                  size: 13,
                  color: review.upvoted ? AppColors.accent : AppColors.dim,
                ),
                label: Text(
                  review.upvotes > 0 ? '${review.upvotes}' : 'Helpful',
                  style: const TextStyle(fontSize: 10.5, color: AppColors.dim),
                ),
              ),
              const SizedBox(width: 10),
              TextButton(
                onPressed: widget.onReply,
                style: TextButton.styleFrom(
                    padding: EdgeInsets.zero, minimumSize: const Size(0, 30)),
                child: const Text('Reply',
                    style: TextStyle(fontSize: 10.5, color: AppColors.dim)),
              ),
              if (review.mine) ...[
                const Spacer(),
                TextButton(
                  onPressed: widget.onEdit,
                  style: TextButton.styleFrom(
                      padding: EdgeInsets.zero, minimumSize: const Size(0, 30)),
                  child: const Text('Edit',
                      style: TextStyle(fontSize: 10.5, color: AppColors.dim)),
                ),
                const SizedBox(width: 10),
                TextButton(
                  onPressed: widget.onDelete,
                  style: TextButton.styleFrom(
                      padding: EdgeInsets.zero, minimumSize: const Size(0, 30)),
                  child: const Text('Delete',
                      style:
                          TextStyle(fontSize: 10.5, color: AppColors.danger)),
                ),
              ],
            ],
          ),
          if (review.replies.isNotEmpty) ...[
            const SizedBox(height: 4),
            Container(
              margin: const EdgeInsets.only(left: 8),
              padding: const EdgeInsets.only(left: 12),
              decoration: const BoxDecoration(
                border: Border(left: BorderSide(color: AppColors.border)),
              ),
              child: Column(
                children: [
                  for (final reply in review.replies)
                    _ReplyRow(
                      reply: reply,
                      onUpvote: () => widget.onReplyUpvote(reply),
                      onEdit: () => widget.onReplyEdit(reply),
                      onDelete: () => widget.onReplyDelete(reply),
                    ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _ReplyRow extends StatelessWidget {
  const _ReplyRow({
    required this.reply,
    required this.onUpvote,
    required this.onEdit,
    required this.onDelete,
  });

  final Review reply;
  final VoidCallback onUpvote, onEdit, onDelete;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _ReviewHead(review: reply, compact: true),
          const SizedBox(height: 5),
          Text(reply.body ?? '',
              style: const TextStyle(
                  fontSize: 12, height: 1.55, color: AppColors.ink3)),
          Row(
            children: [
              TextButton.icon(
                onPressed: onUpvote,
                style: TextButton.styleFrom(
                    padding: EdgeInsets.zero, minimumSize: const Size(0, 28)),
                icon: Icon(
                  reply.upvoted ? Icons.thumb_up : Icons.thumb_up_outlined,
                  size: 12,
                  color: reply.upvoted ? AppColors.accent : AppColors.dim,
                ),
                label: Text(
                  reply.upvotes > 0 ? '${reply.upvotes}' : 'Helpful',
                  style: const TextStyle(fontSize: 10, color: AppColors.dim),
                ),
              ),
              if (reply.mine) ...[
                const Spacer(),
                TextButton(
                  onPressed: onEdit,
                  style: TextButton.styleFrom(
                      padding: EdgeInsets.zero, minimumSize: const Size(0, 28)),
                  child: const Text('Edit',
                      style: TextStyle(fontSize: 10, color: AppColors.dim)),
                ),
                const SizedBox(width: 8),
                TextButton(
                  onPressed: onDelete,
                  style: TextButton.styleFrom(
                      padding: EdgeInsets.zero, minimumSize: const Size(0, 28)),
                  child: const Text('Delete',
                      style: TextStyle(fontSize: 10, color: AppColors.danger)),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }
}

class _ReviewHead extends StatelessWidget {
  const _ReviewHead({required this.review, this.compact = false});

  final Review review;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final size = compact ? 24.0 : 30.0;
    return Row(
      children: [
        CoverPlate(
          seed: review.userName,
          imageUrl: review.userAvatar,
          width: size,
          height: size,
          radius: size / 2,
          glyph:
              review.userName.isEmpty ? '?' : review.userName[0].toUpperCase(),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Flexible(
                    child: GestureDetector(
                      onTap: (review.username ?? '').isEmpty
                          ? null
                          : () => Navigator.pushNamed(
                              context, '/u/${review.username}'),
                      child: Text(review.userName,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                              fontSize: compact ? 11.5 : 12.5,
                              fontWeight: FontWeight.w700)),
                    ),
                  ),
                  if (review.isStaff) ...[
                    const SizedBox(width: 6),
                    Container(
                      padding: const EdgeInsets.symmetric(
                          horizontal: 5, vertical: 1),
                      decoration: BoxDecoration(
                        color: AppColors.accentSoft,
                        borderRadius: BorderRadius.circular(4),
                      ),
                      child: const Text('EDITORIAL',
                          style: TextStyle(
                              fontSize: 8,
                              fontWeight: FontWeight.w800,
                              color: AppColors.accent)),
                    ),
                  ],
                ],
              ),
              Row(
                children: [
                  for (var i = 1; i <= 5; i++)
                    Icon(
                      i <= review.rating ? Icons.star : Icons.star_border,
                      size: compact ? 10 : 11,
                      color: AppColors.accent,
                    ),
                  const SizedBox(width: 6),
                  Text(
                      '${_shortDate(review.createdAt)}${review.editedAt != null ? ' · edited' : ''}',
                      style: TextStyle(
                          fontSize: compact ? 9 : 9.5, color: AppColors.dim)),
                ],
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class _ListPicker extends StatelessWidget {
  const _ListPicker({required this.lists});

  final List<CourseCollection> lists;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 20, 20, 24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('Add to a list',
              style: TextStyle(fontSize: 19, fontWeight: FontWeight.w800)),
          const SizedBox(height: 4),
          const Text('Lists keep related courses together.',
              style: TextStyle(fontSize: 11.5, color: AppColors.dim)),
          const SizedBox(height: 12),
          if (lists.isEmpty)
            Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Text(
                  'You have no lists yet. Build one from Collections first.',
                  style: TextStyle(fontSize: 12, color: AppColors.dim),
                ),
                const SizedBox(height: 12),
                FilledButton(
                  onPressed: () {
                    Navigator.pop(context);
                    Navigator.pushNamed(context, '/lists');
                  },
                  child: const Text('Open Collections'),
                ),
              ],
            )
          else
            Flexible(
              child: ListView.builder(
                shrinkWrap: true,
                itemCount: lists.length,
                itemBuilder: (context, i) {
                  final l = lists[i];
                  return ListTile(
                    contentPadding: EdgeInsets.zero,
                    leading: const Icon(Icons.layers_outlined,
                        size: 18, color: AppColors.accent),
                    title: Text(l.name, style: const TextStyle(fontSize: 13.5)),
                    subtitle: Text(
                        '${l.itemCount} course${l.itemCount == 1 ? '' : 's'} · ${l.visibility}',
                        style: const TextStyle(
                            fontSize: 10.5, color: AppColors.dim)),
                    trailing: const Icon(Icons.add,
                        size: 18, color: AppColors.accent),
                    onTap: () => Navigator.pop(context, l),
                  );
                },
              ),
            ),
        ],
      ),
    );
  }
}

/// Progress and the certificate for the current course. Archive courses list
/// their Telegram files here so they can be ticked off like lessons.
class _ProgressCard extends StatefulWidget {
  const _ProgressCard({
    required this.progress,
    required this.marking,
    required this.slug,
    required this.courseIsPremium,
    required this.onToggle,
    required this.onIssue,
    required this.onToast,
    required this.onDownload,
    required this.onPremium,
  });

  final Map<String, dynamic> progress;
  final bool marking, courseIsPremium;
  final String slug;
  final Future<void> Function(String unitId, bool done) onToggle;
  final Future<void> Function() onIssue;
  final ValueChanged<String> onToast;
  final VoidCallback onDownload, onPremium;

  @override
  State<_ProgressCard> createState() => _ProgressCardState();
}

class _ProgressCardState extends State<_ProgressCard> {
  /// The web keeps the long module list folded away: the summary answers
  /// "how far am I?" and "Details" opts into the tick-by-tick list.
  bool _open = false;
  bool _issuing = false;

  Future<void> _openUrl(String url) async {
    final uri = Uri.tryParse(url);
    if (uri == null) return;
    final ok = await launchUrl(uri, mode: LaunchMode.externalApplication);
    if (!ok) widget.onToast('Could not open $url');
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.progress;
    final total = (p['total'] as num?)?.toInt() ?? 0;
    final completed = (p['completed'] as num?)?.toInt() ?? 0;
    final pct = (p['pct'] as num?)?.toDouble() ?? 0;
    final unitType = p['unitType'] as String? ?? 'none';
    final unitLabel = p['unitLabel'] as String? ?? 'lesson';
    final units = (p['units'] as List?) ?? [];
    final cert = p['certificate'] is Map
        ? Map<String, dynamic>.from(p['certificate'] as Map)
        : null;
    final premium = p['premiumActive'] == true;
    final downloaded = p['downloaded'] == true;
    final unitWord = unitLabel == 'module' ? 'modules' : 'lessons';
    final locked = unitType == 'file' && !downloaded;
    final nextLesson = ((p['lessons'] as List?) ?? [])
        .map((e) => Map<String, dynamic>.from(e as Map))
        .where((e) => e['completed'] != true)
        .cast<Map<String, dynamic>?>()
        .firstWhere((e) => true, orElse: () => null);

    return Container(
      padding: const EdgeInsets.all(15),
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.border),
        borderRadius: BorderRadius.circular(16),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Text('Your progress',
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w800)),
              const Spacer(),
              TextButton.icon(
                onPressed: () => setState(() => _open = !_open),
                style: TextButton.styleFrom(
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                  minimumSize: const Size(0, 32),
                  foregroundColor: AppColors.ink4,
                  textStyle: const TextStyle(
                      fontSize: 11.5, fontWeight: FontWeight.w700),
                ),
                icon: Icon(_open ? Icons.expand_less : Icons.expand_more,
                    size: 16),
                label: Text(_open ? 'Hide details' : 'Details'),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              _ProgressRing(pct: pct),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Wrap(
                      spacing: 8,
                      runSpacing: 4,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        Text('${pct.toStringAsFixed(0)}%',
                            style: const TextStyle(
                                fontSize: 24,
                                height: 1,
                                fontWeight: FontWeight.w900)),
                        Text('$completed/$total $unitWord',
                            style: const TextStyle(
                                fontSize: 10,
                                fontFamily: 'GeistMono',
                                color: AppColors.dim)),
                        if (cert != null)
                          Container(
                            padding: const EdgeInsets.symmetric(
                                horizontal: 7, vertical: 2),
                            decoration: BoxDecoration(
                              color: AppColors.accentSoft,
                              borderRadius: BorderRadius.circular(5),
                            ),
                            child: const Text('Certificate earned',
                                style: TextStyle(
                                    fontSize: 8.5,
                                    fontWeight: FontWeight.w800,
                                    color: AppColors.accent)),
                          ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(999),
                      child: LinearProgressIndicator(
                        value: (pct / 100).clamp(0, 1),
                        minHeight: 7,
                        backgroundColor: AppColors.surfaceRaised,
                        valueColor: const AlwaysStoppedAnimation<Color>(
                            AppColors.accent),
                      ),
                    ),
                    const SizedBox(height: 7),
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            locked
                                ? 'Download the course to unlock marking'
                                : 'Progress is saved to your account',
                            style: const TextStyle(
                                fontSize: 10.5, color: AppColors.dim),
                          ),
                        ),
                        if (nextLesson != null)
                          TextButton(
                            onPressed: () => Navigator.pushNamed(
                              context,
                              '/courses/${widget.slug}/lessons/${nextLesson['id']}',
                            ),
                            style: TextButton.styleFrom(
                              padding:
                                  const EdgeInsets.symmetric(horizontal: 8),
                              minimumSize: const Size(0, 30),
                            ),
                            child: Text(
                              completed > 0 ? 'Continue' : 'Start',
                              style: const TextStyle(
                                  fontSize: 11, fontWeight: FontWeight.w800),
                            ),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (locked) ...[
            const SizedBox(height: 12),
            Container(
              padding: const EdgeInsets.all(11),
              decoration: BoxDecoration(
                color: AppColors.surfaceSunk,
                border: Border.all(color: AppColors.border),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Text.rich(
                      TextSpan(children: [
                        const TextSpan(
                            text: 'Download first. ',
                            style: TextStyle(fontWeight: FontWeight.w700)),
                        const TextSpan(
                            text:
                                'Progress can only be marked after the files are delivered to your Telegram.'),
                      ]),
                      style: const TextStyle(
                          fontSize: 11, height: 1.45, color: AppColors.ink4),
                    ),
                  ),
                  const SizedBox(width: 8),
                  FilledButton.icon(
                    onPressed: widget.courseIsPremium && !premium
                        ? widget.onPremium
                        : widget.onDownload,
                    style: FilledButton.styleFrom(
                      padding: const EdgeInsets.symmetric(
                          horizontal: 11, vertical: 7),
                      minimumSize: const Size(0, 34),
                      textStyle: const TextStyle(
                          fontSize: 10.5, fontWeight: FontWeight.w700),
                    ),
                    icon: Icon(
                        widget.courseIsPremium && !premium
                            ? Icons.workspace_premium_outlined
                            : Icons.download,
                        size: 13),
                    label: Text(widget.courseIsPremium && !premium
                        ? 'Unlock Premium'
                        : 'Download course'),
                  ),
                ],
              ),
            ),
          ],
          if (_open) ...[
            if (unitType == 'file') ...[
              const SizedBox(height: 10),
              for (final raw in units)
                _unitRow(Map<String, dynamic>.from(raw as Map), locked),
            ],
            const SizedBox(height: 12),
            const Divider(height: 1, color: AppColors.border),
            const SizedBox(height: 11),
            if (cert != null)
              Wrap(
                spacing: 8,
                runSpacing: 6,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Text('Certificate of completion  ${cert['serial'] ?? ''}',
                      style: const TextStyle(
                          fontSize: 12, fontWeight: FontWeight.w700)),
                  OutlinedButton(
                    onPressed: () =>
                        Navigator.pushNamed(context, '/certificates'),
                    child: const Text('View & verify'),
                  ),
                  OutlinedButton(
                    onPressed: () => _openUrl((cert['pdfUrl'] as String?) ??
                        '$_webApp/api/certificates/${cert['serial']}/pdf'),
                    child: const Text('Download PDF'),
                  ),
                ],
              )
            else if (total > 0 && completed == total)
              premium
                  ? Row(
                      children: [
                        Expanded(
                          child: Text('Every $unitLabel is done.',
                              style: const TextStyle(fontSize: 12)),
                        ),
                        FilledButton(
                          onPressed: _issuing
                              ? null
                              : () async {
                                  setState(() => _issuing = true);
                                  await widget.onIssue();
                                  if (mounted) setState(() => _issuing = false);
                                },
                          child: Text(
                              _issuing ? 'Issuing…' : 'Get my certificate'),
                        ),
                      ],
                    )
                  : Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Every $unitLabel is done. Certificates are part of Premium.',
                          style: const TextStyle(fontSize: 12),
                        ),
                        TextButton(
                          style: TextButton.styleFrom(padding: EdgeInsets.zero),
                          onPressed: () =>
                              Navigator.pushNamed(context, '/premium'),
                          child: const Text('Unlock certificates'),
                        ),
                      ],
                    )
            else
              Text(
                'Mark every $unitLabel complete to earn a certificate. Tracking is free; issuing it is part of Premium.',
                style: const TextStyle(
                    fontSize: 11, height: 1.5, color: AppColors.dim),
              ),
          ],
        ],
      ),
    );
  }

  Widget _unitRow(Map<String, dynamic> u, bool locked) {
    final done = u['completed'] == true;
    final blocked = !done && locked;
    final title = (u['title'] as String?) ?? 'Module';
    final section = (u['sectionTitle'] as String?) ?? '';
    final size = (u['sizeMb'] as num?)?.toDouble();
    final sub = [
      if (section.isNotEmpty) section,
      if (size != null) _bytesLabel(size),
      done
          ? 'Completed'
          : blocked
              ? 'Download first'
              : 'Mark when you have the file',
    ].join(' · ');
    return InkWell(
      borderRadius: BorderRadius.circular(8),
      onTap: widget.marking || blocked
          ? null
          : () => widget.onToggle('${u['id']}', done),
      child: Opacity(
        opacity: blocked ? .6 : 1,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 7),
          child: Row(
            children: [
              Icon(
                done ? Icons.check_circle : Icons.radio_button_unchecked,
                size: 19,
                color: done ? AppColors.accent : AppColors.dim,
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(fontSize: 12.5)),
                    Text(sub,
                        style: const TextStyle(
                            fontSize: 10.5, color: AppColors.dim)),
                  ],
                ),
              ),
              if (blocked)
                const Icon(Icons.lock_outline, size: 13, color: AppColors.dim)
              else
                Text(
                  widget.marking
                      ? 'Saving…'
                      : done
                          ? 'Undo'
                          : 'Mark',
                  style: const TextStyle(
                      fontSize: 10.5,
                      fontWeight: FontWeight.w800,
                      color: AppColors.accent),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ProgressRing extends StatelessWidget {
  const _ProgressRing({required this.pct});
  final double pct;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: 58,
      height: 58,
      child: Stack(
        alignment: Alignment.center,
        children: [
          SizedBox(
            width: 58,
            height: 58,
            child: CircularProgressIndicator(
              value: (pct / 100).clamp(0, 1),
              strokeWidth: 5,
              backgroundColor: AppColors.surfaceRaised,
              valueColor: const AlwaysStoppedAnimation<Color>(AppColors.accent),
            ),
          ),
          Text('${pct.toStringAsFixed(0)}%',
              style:
                  const TextStyle(fontSize: 12, fontWeight: FontWeight.w900)),
        ],
      ),
    );
  }
}

const _months = [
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

String _shortDate(DateTime d) => '${d.day} ${_months[d.month - 1]} ${d.year}';
