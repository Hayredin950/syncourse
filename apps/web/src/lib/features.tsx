"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { get, post } from "./api";
import { useAuth } from "./auth";

/**
 * Server-authoritative feature flags.
 *
 * The API decides what this viewer may see; this provider only mirrors that
 * answer so the client can hide navigation, rails and routes. Nothing here is
 * a security boundary — every gated API call re-checks on the server, so a
 * hand-crafted request with a hidden feature's URL still gets a 404. Hiding is
 * for humans; the server check is for everyone else.
 */
export type FeatureStage = "admin" | "public" | "off";

export interface FeatureRecord {
  key: string;
  label: string;
  description: string;
  stage: FeatureStage;
  categorySlug: string | null;
  deepLink: string | null;
  releasedAt: string | null;
  announceOnRelease: boolean;
  sortOrder: number;
}

export interface FeatureRelease {
  id: string;
  featureKey: string;
  title: string;
  body: string;
  deepLink: string | null;
  releasedAt: string;
}

export interface FeatureCatalog {
  isStaff: boolean;
  features: FeatureRecord[];
  release: FeatureRelease | null;
}

/**
 * Used only when the flagship `/features` call fails.
 *
 * Failing *open* for the shipped, public surfaces keeps a network blip from
 * turning the whole site into a 404; unreleased keys are absent, so they stay
 * closed. The server still enforces the real answer on every request.
 */
const FALLBACK_STAGES: Record<string, FeatureStage> = {
  ethiopian: "admin",
  books: "admin",
  circles: "public",
  assistant: "public",
  premium: "public",
  recommendations: "public",
};

interface FeaturesContextValue {
  loading: boolean;
  isStaff: boolean;
  features: FeatureRecord[];
  /** The unseen release notice for this reader, if any. */
  release: FeatureRelease | null;
  stage: (key: string) => FeatureStage | undefined;
  canSee: (key: string) => boolean;
  dismissRelease: () => Promise<void>;
  refresh: () => Promise<void>;
}

const FeaturesContext = createContext<FeaturesContextValue | null>(null);

export function FeaturesProvider({ children }: { children: React.ReactNode }) {
  const { user, token, loading: authLoading } = useAuth();
  const [catalog, setCatalog] = useState<FeatureCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [dismissing, setDismissing] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await get<FeatureCatalog>("/features");
      setCatalog(data);
    } catch {
      // Keep whatever we had; a transient failure must not flash the nav.
    } finally {
      setLoading(false);
    }
  }, []);

  // Refetch when the identity changes: a signed-out visitor gets the public
  // catalogue, staff get their previews, and a reader gets their release.
  useEffect(() => {
    if (authLoading) return;
    setLoading(true);
    void load();
  }, [authLoading, token, user?.id, user?.isStaff, load]);

  const stages = useMemo(() => {
    const map = new Map<string, FeatureStage>();
    for (const f of catalog?.features ?? []) map.set(f.key, f.stage);
    return map;
  }, [catalog]);

  const stage = useCallback(
    (key: string) => stages.get(key) ?? FALLBACK_STAGES[key],
    [stages],
  );

  const canSee = useCallback(
    (key: string) => {
      const value = stages.get(key) ?? FALLBACK_STAGES[key];
      if (value === "public") return true;
      if (value === "admin") return !!catalog?.isStaff;
      return false;
    },
    [stages, catalog?.isStaff],
  );

  const dismissRelease = useCallback(async () => {
    const current = catalog?.release;
    if (!current || dismissing) return;
    setDismissing(true);
    // Clear immediately: the dialog must close on tap even if the network is
    // slow. The seen row is idempotent on the server, so a retry is harmless.
    setCatalog((prev) => (prev ? { ...prev, release: null } : prev));
    try {
      await post(`/features/releases/${current.id}/seen`, {});
    } catch {
      // Restore so the next open can try again rather than silently losing it.
      setCatalog((prev) => (prev ? { ...prev, release: current } : prev));
    } finally {
      setDismissing(false);
    }
  }, [catalog?.release, dismissing]);

  const value: FeaturesContextValue = {
    loading,
    isStaff: !!catalog?.isStaff,
    features: catalog?.features ?? [],
    release: catalog?.release ?? null,
    stage,
    canSee,
    dismissRelease,
    refresh: load,
  };

  return <FeaturesContext.Provider value={value}>{children}</FeaturesContext.Provider>;
}

export function useFeatures() {
  const ctx = useContext(FeaturesContext);
  if (!ctx) throw new Error("useFeatures must be used inside FeaturesProvider");
  return ctx;
}
