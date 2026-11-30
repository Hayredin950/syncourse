import 'package:flutter/material.dart';

import '../api.dart';
import '../features.dart';
import '../models.dart';
import '../theme.dart';
import '../widgets/ui.dart';

(String, String, String)? _stageInfo(String key) {
  for (final s in _stages) {
    if (s.$1 == key) return s;
  }
  return null;
}

const _stages = <(String, String, String)>[
  (
    'admin',
    'Admin preview',
    'Staff only — nobody else can see or fetch it.',
  ),
  (
    'public',
    'Public',
    'Released to everyone; a one-time notice is sent.',
  ),
  (
    'off',
    'Off',
    'Hidden from everyone, including staff.',
  ),
];

/// Staff-only release console, mirroring `apps/web/src/app/admin/features`.
///
/// Every client asks the API what it may show, and every gated endpoint
/// re-checks the same answer. Flipping a row here changes the web app, this app
/// and any future client on its next request — no deploy required.
class FeaturesScreen extends StatefulWidget {
  const FeaturesScreen({super.key});

  @override
  State<FeaturesScreen> createState() => _FeaturesScreenState();
}

class _FeaturesScreenState extends State<FeaturesScreen> {
  List<FeatureRecord>? _rows;
  String? _error;
  String? _busy;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final rows = await Api.adminFeatures();
      if (!mounted) return;
      setState(() => _rows = rows);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _rows = const [];
        _error = '$e';
      });
    }
  }

  Future<void> _setStage(FeatureRecord row, String stage) async {
    if (row.stage == stage || _busy != null) return;
    setState(() => _busy = row.key);
    try {
      await Api.setFeatureStage(row.key, stage);
      if (!mounted) return;
      setState(() {
        _rows = _rows
            ?.map((f) => f.key == row.key ? _copyStage(f, stage) : f)
            .toList();
      });
      // Refresh the shared catalogue so the app's own gates follow immediately.
      await FeaturesController.instance.refresh();
      if (mounted) {
        ScaffoldMessenger.of(context)
          ..hideCurrentSnackBar()
          ..showSnackBar(SnackBar(
            content: Text(
              stage == 'public'
                  ? '${row.label} released to everyone'
                  : stage == 'admin'
                      ? '${row.label} is back to admin preview'
                      : '${row.label} is off for everyone',
            ),
          ));
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
          ..hideCurrentSnackBar()
          ..showSnackBar(SnackBar(content: Text('$e')));
      }
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  static FeatureRecord _copyStage(FeatureRecord f, String stage) {
    // `FeatureRecord` is immutable and only the stage changes; rebuild it from
    // JSON so the two representations stay in one place.
    return FeatureRecord.fromJson({
      'key': f.key,
      'label': f.label,
      'description': f.description,
      'stage': stage,
      'categorySlug': f.categorySlug,
      'deepLink': f.deepLink,
      'releasedAt': f.releasedAt,
      'announceOnRelease': f.announceOnRelease,
      'sortOrder': f.sortOrder,
      if (f.lastReleaseTitle != null)
        'lastRelease': {
          'title': f.lastReleaseTitle,
          'releasedAt': f.lastReleaseAt
        },
    });
  }

  @override
  Widget build(BuildContext context) {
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
              SyncourseHeader(
                title: 'Feature releases',
                showBack: Navigator.canPop(context),
              ),
              const Padding(
                padding: EdgeInsets.fromLTRB(16, 0, 16, 12),
                child: Text(
                  'Unfinished surfaces stay in Admin preview until you release '
                  'them. The API enforces this for every client, so hiding a '
                  'nav link is not the only protection — a hand-crafted request '
                  'still gets a 404.',
                  style: TextStyle(
                      fontSize: 12.5, height: 1.5, color: AppColors.dim),
                ),
              ),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
                  child: LoadError(message: _error!, onRetry: _load),
                ),
              if (_rows == null)
                const Padding(
                  padding: EdgeInsets.all(32),
                  child: Center(child: CircularProgressIndicator()),
                )
              else if (_rows!.isEmpty && _error == null)
                const Padding(
                  padding: EdgeInsets.all(32),
                  child: Center(
                    child: Text('No features registered',
                        style: TextStyle(color: AppColors.dim)),
                  ),
                )
              else
                for (final row in _rows!)
                  _FeatureCard(
                    row: row,
                    busy: _busy == row.key,
                    onStage: (stage) => _setStage(row, stage),
                  ),
              const Padding(
                padding: EdgeInsets.fromLTRB(16, 14, 16, 0),
                child: Text(
                  'Going public creates a release notice and one bell '
                  'notification per reader. Returning to Admin preview or Off '
                  'is silent and takes effect on the next request.',
                  style: TextStyle(
                      fontSize: 11, height: 1.5, color: AppColors.ink5),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _FeatureCard extends StatelessWidget {
  const _FeatureCard({
    required this.row,
    required this.busy,
    required this.onStage,
  });

  final FeatureRecord row;
  final bool busy;
  final ValueChanged<String> onStage;

  @override
  Widget build(BuildContext context) {
    final stage = _stageInfo(row.stage);
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 0, 16, 10),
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
              Expanded(
                child: Text(
                  row.label,
                  style: const TextStyle(
                    fontSize: 14.5,
                    fontWeight: FontWeight.w800,
                    color: AppColors.text,
                  ),
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: row.stage == 'public'
                      ? AppColors.success.withValues(alpha: .16)
                      : AppColors.accentSoft,
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      row.stage == 'public'
                          ? Icons.visibility_outlined
                          : Icons.visibility_off_outlined,
                      size: 12,
                      color: row.stage == 'public'
                          ? AppColors.success
                          : AppColors.accent,
                    ),
                    const SizedBox(width: 4),
                    Text(
                      stage?.$2 ?? row.stage,
                      style: TextStyle(
                        fontSize: 10,
                        fontWeight: FontWeight.w800,
                        color: row.stage == 'public'
                            ? AppColors.success
                            : AppColors.accent,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 2),
          Text(
            row.categorySlug == null
                ? row.key
                : '${row.key} · ${row.categorySlug}',
            style: const TextStyle(
              fontFamily: 'GeistMono',
              fontSize: 10,
              color: AppColors.ink5,
            ),
          ),
          if (row.description.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              row.description,
              style: const TextStyle(
                  fontSize: 11.5, height: 1.45, color: AppColors.dim),
            ),
          ],
          const SizedBox(height: 10),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              for (final s in _stages)
                _StageButton(
                  label: s.$2,
                  active: row.stage == s.$1,
                  disabled: busy || row.stage == s.$1,
                  onTap: () => onStage(s.$1),
                ),
            ],
          ),
          if (row.lastReleaseTitle != null) ...[
            const SizedBox(height: 8),
            Text(
              'Last release: ${row.lastReleaseTitle}',
              style: const TextStyle(fontSize: 10.5, color: AppColors.ink5),
            ),
          ],
        ],
      ),
    );
  }
}

class _StageButton extends StatelessWidget {
  const _StageButton({
    required this.label,
    required this.active,
    required this.disabled,
    required this.onTap,
  });

  final String label;
  final bool active;
  final bool disabled;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Opacity(
      opacity: disabled && !active ? .55 : 1,
      child: TextButton(
        onPressed: disabled ? null : onTap,
        style: TextButton.styleFrom(
          foregroundColor: active ? const Color(0xFF161310) : AppColors.ink4,
          backgroundColor: active ? AppColors.accent : AppColors.surfaceRaised,
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          minimumSize: Size.zero,
          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(8),
            side: BorderSide(
              color: active ? AppColors.accent : AppColors.hairline,
            ),
          ),
        ),
        child: Text(label,
            style:
                const TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700)),
      ),
    );
  }
}
