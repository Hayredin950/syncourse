"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, GraduationCap } from "lucide-react";
import { get } from "@/lib/api";
import type { CategoryNode } from "@/lib/types";
import { MobileHeader } from "@/components/Nav";
import { LoadError } from "@/components/LoadError";
import { SkCards } from "@/components/Skeleton";
import BackButton from "@/components/BackButton";
import FeatureGate from "@/components/FeatureGate";

/**
 * Ethiopian study material.
 *
 * The shelf is a taxonomy, not a feed: a student arrives knowing their year and
 * department, so the page is the tree (Freshman → year, Engineering →
 * department, University) and each branch is one tap from the material. Every
 * branch links to /resources with a category filter, which is the same library
 * and the same Premium gate as everything else.
 */
export default function EthiopianPage() {
  return (
    <FeatureGate feature="ethiopian">
      <EthiopianShelf />
    </FeatureGate>
  );
}

function EthiopianShelf() {
  const [tree, setTree] = useState<CategoryNode[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    get<CategoryNode[]>("/categories/tree")
      .then(setTree)
      .catch(() => setFailed(true));
  }, []);

  const root = tree?.find((c) => c.slug === "ethiopian") ?? null;

  return (
    <main className="page">
      <MobileHeader title="Ethiopian" />
      <BackButton fallback="/" />

      <header style={{ marginBottom: 24 }}>
        <span className="eyebrow">Ethiopian · study material</span>
        <h1 className="display page-title">Notes, slides and exams by year</h1>
        <p className="muted" style={{ maxWidth: 620 }}>
          Freshman and engineering material grouped the way a student looks for it: year first, then
          department, then course. Every pack is cleaned before it is published, and only material we
          are allowed to share is hosted here.
        </p>
        {root && (
          <p className="mono" style={{ fontSize: 12 }}>
            {root.resourceCount.toLocaleString("en-US")} items ·{" "}
            <Link href="/resources?category=ethiopian">browse everything</Link>
          </p>
        )}
      </header>

      {failed ? (
        <LoadError title="We couldn't load the Ethiopian shelves" onRetry={() => window.location.reload()} />
      ) : tree === null ? (
        <SkCards n={4} grid="res-grid" label="Loading the shelves" />
      ) : !root || root.children.length === 0 ? (
        <div className="dark-panel res-empty">
          <GraduationCap size={26} style={{ color: "hsl(var(--primary))" }} />
          <h3>The shelves are being filled</h3>
          <p className="muted">
            Study material appears here as soon as it is uploaded, cleaned and approved. Check back, or
            ask in the community for a specific course.
          </p>
          <Link href="/resources" className="btn">
            Browse the whole library <ArrowRight size={13} />
          </Link>
        </div>
      ) : (
        <div style={{ display: "grid", gap: 22 }}>
          {root.children.map((branch) => (
            <section key={branch.id} className="dark-panel" style={{ padding: 18 }}>
              <div className="section-head" style={{ marginBottom: 10 }}>
                <h2 style={{ margin: 0, fontSize: 18 }}>
                  {branch.icon ? `${branch.icon} ` : ""}
                  {branch.name}
                </h2>
                <Link href={`/resources?category=${branch.slug}`} className="muted" style={{ fontSize: 12 }}>
                  See all <ArrowRight size={11} style={{ verticalAlign: "middle" }} />
                </Link>
              </div>
              {branch.children.length === 0 ? (
                <p className="muted" style={{ fontSize: 13, margin: 0 }}>
                  Nothing published in this branch yet.
                </p>
              ) : (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {branch.children.map((child) => (
                    <Link
                      key={child.id}
                      href={`/resources?category=${child.slug}`}
                      className="badge"
                      style={{ padding: "8px 12px", fontSize: 12.5 }}
                    >
                      {child.icon ? `${child.icon} ` : ""}
                      {child.name}
                      <span className="mono" style={{ marginLeft: 6, opacity: 0.7 }}>
                        {child.resourceCount + child.courseCount}
                      </span>
                    </Link>
                  ))}
                </div>
              )}
            </section>
          ))}
        </div>
      )}
    </main>
  );
}
