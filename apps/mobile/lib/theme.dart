import 'package:flutter/material.dart';

/// Mirrors the web design tokens in `apps/web/src/app/globals.css`: the warm
/// near-black ramp, the amber "ring" accent and the six-rung ink ladder.
///
/// The web is the source of truth. Every value below is named the same thing it
/// is named there, so a change on one client is easy to carry to the other:
/// `--s-0`…`--s-4` are the five surfaces, `--ink-1`…`--ink-5` the text ladder,
/// `--r-*` the radius ladder and `--e-*` the elevation ladder.
class AppTheme {
  static ThemeData get dark => buildTheme();
}

/// The web's `@media (max-width: 760px)` boundary: below it the phone layout
/// (mobile header, floating tab bar) is used; at or above it the desktop shell
/// (top bar, 1240px page) takes over.
const kDesktopBreakpoint = 760.0;

/// The web's `.page { width: min(1240px, 91vw) }` ceiling.
const kPageMaxWidth = 1240.0;

class AppColors {
  static const bg = Color(0xFF0E0E0D);
  static const surface = Color(0xFF161513);
  static const surfaceSunk = Color(0xFF121110);
  static const surfaceRaised = Color(0xFF201E1B);
  static const surfaceHover = Color(0xFF2A2723);
  static const surfaceFloat = Color(0xFF322E29);
  static const border = Color(0xFF2E2A26);
  static const hairline = Color(0x1AFFFFFF);
  static const hairlineStrong = Color(0x3DFFFFFF);
  static const text = Color(0xFFF5F2EA);
  static const ink1 = Color(0xFFE9E3D7);
  static const ink2 = Color(0xFFDDD6C9);
  static const ink3 = Color(0xFFCEC6B8);
  static const ink4 = Color(0xFFB8AFA4);
  static const ink5 = Color(0xFF948B80);
  static const muted = Color(0xFFB8AFA4);
  static const dim = Color(0xFF948B80);
  static const accent = Color(0xFFE8A13A);
  static const accentHover = Color(0xFFF3B45B);
  static const accentDeep = Color(0xFFC9822A);
  static const accentSoft = Color(0x24E8A13A);
  static const accentLine = Color(0x59E8A13A);
  static const danger = Color(0xFFC4503A);
  static const success = Color(0xFF30A46C);
  static const premium = Color(0xFFE8A13A);
}

/// The web's radius ladder (`--r-2xs` … `--r-full`). A surface that agrees with
/// itself is most of what reads as "finished", so new widgets should reach for
/// these instead of picking another 1px-different literal.
class AppRadius {
  static const xs = 8.0;
  static const sm = 10.0;
  static const md = 12.0;
  static const lg = 16.0;
  static const xl = 18.0;
  static const xxl = 22.0;
  static const full = 999.0;
}

/// The web's elevation ladder (`--e-1` … `--e-4`).
class AppShadows {
  static const e1 = [
    BoxShadow(color: Color(0x59000000), blurRadius: 2, offset: Offset(0, 1)),
  ];
  static const e2 = [
    BoxShadow(
        color: Color(0xCC000000),
        blurRadius: 24,
        offset: Offset(0, 10),
        spreadRadius: -14),
  ];
  static const e3 = [
    BoxShadow(
        color: Color(0xD9000000),
        blurRadius: 42,
        offset: Offset(0, 18),
        spreadRadius: -18),
  ];
  static const e4 = [
    BoxShadow(
        color: Color(0xE6000000),
        blurRadius: 70,
        offset: Offset(0, 28),
        spreadRadius: -22),
  ];

  /// The amber halo the web uses behind the brand dot and the CTA.
  static const glow = [
    BoxShadow(color: Color(0x24E8A13A), blurRadius: 18, spreadRadius: 2),
  ];
}

/// Backgrounds the web paints with CSS gradients. Flutter has no `background`
/// shorthand, so the same recipes live here once and are reused.
class AppGradients {
  /// `.site-shell`: a single warm light source above the page, so the near-black
  /// never reads as a flat void.
  static const shell = RadialGradient(
    center: Alignment(0.56, -1.12),
    radius: 0.9,
    colors: [Color(0x1AF58C26), Color(0x000E0E0D)],
    stops: [0, 1],
  );

  /// The glass strip behind the desktop top bar (web: `rgba(14,13,11,.8)` +
  /// `backdrop-filter: blur(18px)`).
  static const topBar = Color(0xCC0E0D0B);

  /// The premium CTA. The web uses a solid amber; the gradient is the one
  /// upgrade that keeps it reading as the brightest thing on the page.
  static const cta = LinearGradient(
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
    colors: [Color(0xFFF3B45B), Color(0xFFE8A13A)],
  );

  /// A cover scrim that keeps white type legible over any artwork. Horizontal,
  /// like `.hero` on the web, so the image is still visible on the right.
  static const heroScrim = LinearGradient(
    begin: Alignment.centerLeft,
    end: Alignment.centerRight,
    colors: [Color(0xFA070605), Color(0xE6070605), Color(0x1F070605)],
    stops: [0, .5, 1],
  );

  /// Bottom-up fade used under poster cards.
  static const cardScrim = LinearGradient(
    begin: Alignment.topCenter,
    end: Alignment.bottomCenter,
    colors: [Color(0x00000000), Color(0x00000000), Color(0xB3000000)],
    stops: [0, .58, 1],
  );
}

/// A deterministic hue for a course that has no cover yet — the same trick the
/// web `CoverArt` uses, so a slow or blocked thumbnail leaves a branded plate
/// behind rather than a flat grey hole.
int hueFromString(String s) {
  var h = 0;
  for (final unit in s.codeUnits) {
    h = (h * 31 + unit) % 360;
  }
  return h;
}

ThemeData buildTheme() {
  final base = ThemeData(
    brightness: Brightness.dark,
    useMaterial3: true,
    fontFamily: 'Urbanist',
  );

  // Lufga carries the display voice (the wordmark, section heads, hero titles);
  // Urbanist carries everything you read; Geist Mono is for numbers and small
  // caps metadata, exactly as on the web.
  TextStyle display(double size,
          {FontWeight weight = FontWeight.w700,
          double tracking = -1.2,
          double height = 1.04}) =>
      TextStyle(
        fontFamily: 'Lufga',
        fontSize: size,
        fontWeight: weight,
        letterSpacing: tracking,
        height: height,
        color: AppColors.text,
      );

  TextStyle heading(double size,
          {FontWeight weight = FontWeight.w600,
          double tracking = -0.5,
          double height = 1.15}) =>
      TextStyle(
        fontFamily: 'Lufga',
        fontSize: size,
        fontWeight: weight,
        letterSpacing: tracking,
        height: height,
        color: AppColors.text,
      );

  TextStyle body(double size,
          {FontWeight weight = FontWeight.w400,
          double height = 1.5,
          Color color = AppColors.ink3,
          double tracking = 0}) =>
      TextStyle(
        fontFamily: 'Urbanist',
        fontSize: size,
        fontWeight: weight,
        height: height,
        letterSpacing: tracking,
        color: color,
      );

  TextStyle mono(double size,
          {FontWeight weight = FontWeight.w500,
          Color color = AppColors.dim,
          double tracking = .6}) =>
      TextStyle(
        fontFamily: 'GeistMono',
        fontSize: size,
        fontWeight: weight,
        letterSpacing: tracking,
        color: color,
      );

  final textTheme = base.textTheme.copyWith(
    displayLarge: display(52, weight: FontWeight.w700, tracking: -1.8),
    displayMedium: display(42, tracking: -1.5),
    displaySmall: display(34, tracking: -1.2),
    headlineLarge: heading(30, weight: FontWeight.w600, tracking: -0.9),
    headlineMedium: heading(26, weight: FontWeight.w600, tracking: -0.8),
    headlineSmall: heading(22, weight: FontWeight.w600, tracking: -0.6),
    titleLarge: heading(19, weight: FontWeight.w600, tracking: -0.45),
    titleMedium: heading(16, weight: FontWeight.w600, tracking: -0.3),
    titleSmall: heading(14, weight: FontWeight.w600, tracking: -0.2),
    bodyLarge: body(15, height: 1.55),
    bodyMedium: body(13.5, height: 1.5),
    bodySmall: body(12, height: 1.45, color: AppColors.dim),
    labelLarge:
        body(13, weight: FontWeight.w600, height: 1.2, color: AppColors.text),
    labelMedium:
        body(11.5, weight: FontWeight.w600, height: 1.2, color: AppColors.ink4),
    labelSmall: mono(10, tracking: .7, color: AppColors.dim),
  );

  final scheme = base.colorScheme.copyWith(
    primary: AppColors.accent,
    onPrimary: const Color(0xFF161310),
    primaryContainer: AppColors.accentSoft,
    onPrimaryContainer: AppColors.accentHover,
    secondary: AppColors.accent,
    onSecondary: const Color(0xFF161310),
    surface: AppColors.surface,
    onSurface: AppColors.text,
    surfaceDim: AppColors.bg,
    surfaceBright: AppColors.surfaceFloat,
    surfaceContainerLowest: AppColors.surfaceSunk,
    surfaceContainerLow: AppColors.surface,
    surfaceContainer: AppColors.surfaceRaised,
    surfaceContainerHigh: AppColors.surfaceHover,
    surfaceContainerHighest: AppColors.surfaceFloat,
    onSurfaceVariant: AppColors.ink4,
    outline: AppColors.border,
    outlineVariant: AppColors.hairline,
    error: AppColors.danger,
    onError: Colors.white,
    shadow: Colors.black,
    scrim: Color(0xCC000000),
  );

  RoundedRectangleBorder pill(double r) =>
      RoundedRectangleBorder(borderRadius: BorderRadius.circular(r));

  return base.copyWith(
    scaffoldBackgroundColor: AppColors.bg,
    canvasColor: AppColors.bg,
    colorScheme: scheme,
    textTheme: textTheme,
    primaryTextTheme: textTheme,
    iconTheme: const IconThemeData(color: AppColors.ink3, size: 20),
    hoverColor: const Color(0x0FFFFFFF),
    highlightColor: const Color(0x14FFFFFF),
    focusColor: AppColors.accentSoft,
    splashFactory: InkSparkle.splashFactory,
    splashColor: AppColors.accentSoft,
    appBarTheme: AppBarTheme(
      backgroundColor: AppColors.bg,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      centerTitle: false,
      titleTextStyle: heading(22, tracking: -0.6),
      iconTheme: const IconThemeData(color: AppColors.ink3),
    ),
    cardTheme: CardThemeData(
      color: AppColors.surface,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppRadius.lg),
        side: const BorderSide(color: AppColors.border),
      ),
      clipBehavior: Clip.antiAlias,
    ),
    dialogTheme: DialogThemeData(
      backgroundColor: AppColors.surfaceRaised,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppRadius.xxl),
        side: const BorderSide(color: AppColors.hairline),
      ),
      titleTextStyle: heading(19, tracking: -0.5),
      contentTextStyle: body(13.5, color: AppColors.ink3),
    ),
    bottomSheetTheme: const BottomSheetThemeData(
      backgroundColor: AppColors.surfaceRaised,
      surfaceTintColor: Colors.transparent,
      modalBackgroundColor: AppColors.surfaceRaised,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
    ),
    dividerTheme: const DividerThemeData(
      color: AppColors.border,
      thickness: 1,
      space: 1,
    ),
    chipTheme: base.chipTheme.copyWith(
      backgroundColor: AppColors.surface,
      selectedColor: AppColors.accentSoft,
      secondarySelectedColor: AppColors.accentSoft,
      labelStyle: body(12, weight: FontWeight.w600, color: AppColors.ink2),
      secondaryLabelStyle:
          body(12, weight: FontWeight.w700, color: AppColors.accent),
      side: const BorderSide(color: AppColors.border),
      shape: pill(AppRadius.full),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: AppColors.accent,
        foregroundColor: const Color(0xFF161310),
        disabledBackgroundColor: AppColors.surfaceHover,
        disabledForegroundColor: AppColors.ink5,
        elevation: 0,
        textStyle: body(13,
            weight: FontWeight.w700,
            height: 1.1,
            color: const Color(0xFF161310)),
        shape: pill(AppRadius.full),
        padding: const EdgeInsets.symmetric(horizontal: 22, vertical: 14),
        minimumSize: const Size(0, 42),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        foregroundColor: AppColors.text,
        side: const BorderSide(color: AppColors.hairlineStrong),
        textStyle: body(13,
            weight: FontWeight.w600, height: 1.1, color: AppColors.text),
        shape: pill(AppRadius.full),
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 13),
        minimumSize: const Size(0, 42),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(
        foregroundColor: AppColors.accent,
        textStyle: body(12.5, weight: FontWeight.w600, color: AppColors.accent),
        shape: pill(AppRadius.full),
      ),
    ),
    iconButtonTheme: IconButtonThemeData(
      style: IconButton.styleFrom(
        foregroundColor: AppColors.ink3,
        highlightColor: AppColors.accentSoft,
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: AppColors.surfaceSunk,
      hintStyle: body(13, color: AppColors.dim),
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(AppRadius.full),
        borderSide: const BorderSide(color: AppColors.border),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(AppRadius.full),
        borderSide: const BorderSide(color: AppColors.hairline),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(AppRadius.full),
        borderSide: const BorderSide(color: AppColors.accent, width: 1.4),
      ),
      errorBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(AppRadius.full),
        borderSide: const BorderSide(color: AppColors.danger),
      ),
    ),
    tooltipTheme: TooltipThemeData(
      decoration: BoxDecoration(
        color: AppColors.surfaceFloat,
        borderRadius: BorderRadius.circular(AppRadius.sm),
        border: Border.all(color: AppColors.hairline),
        boxShadow: AppShadows.e3,
      ),
      textStyle: body(11.5, color: AppColors.ink1, height: 1.3),
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 6),
      waitDuration: const Duration(milliseconds: 350),
    ),
    scrollbarTheme: ScrollbarThemeData(
      thickness: const WidgetStatePropertyAll(6),
      radius: const Radius.circular(999),
      thumbColor: WidgetStateProperty.resolveWith(
        (states) => states.contains(WidgetState.hovered)
            ? AppColors.ink5.withValues(alpha: .55)
            : AppColors.hairlineStrong.withValues(alpha: .45),
      ),
      trackColor: const WidgetStatePropertyAll(Colors.transparent),
      crossAxisMargin: 2,
    ),
    progressIndicatorTheme: const ProgressIndicatorThemeData(
      color: AppColors.accent,
      linearTrackColor: AppColors.surfaceHover,
      circularTrackColor: AppColors.surfaceHover,
    ),
    snackBarTheme: SnackBarThemeData(
      backgroundColor: AppColors.surfaceFloat,
      contentTextStyle: body(13, color: AppColors.text),
      actionTextColor: AppColors.accent,
      behavior: SnackBarBehavior.floating,
      elevation: 0,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppRadius.md),
        side: const BorderSide(color: AppColors.hairline),
      ),
    ),
    listTileTheme: ListTileThemeData(
      iconColor: AppColors.ink4,
      textColor: AppColors.text,
      titleTextStyle: body(14, weight: FontWeight.w600, color: AppColors.ink1),
      subtitleTextStyle: body(12, color: AppColors.dim),
      shape: pill(AppRadius.md),
    ),
    popupMenuTheme: PopupMenuThemeData(
      color: AppColors.surfaceFloat,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppRadius.lg),
        side: const BorderSide(color: AppColors.hairline),
      ),
      textStyle: body(13, color: AppColors.ink1),
    ),
  );
}
