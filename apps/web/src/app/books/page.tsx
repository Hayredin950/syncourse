"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, BookMarked } from "lucide-react";
import { get } from "@/lib/api";
import type { CategoryNode } from "@/lib/types";
import { MobileHeader } from "@/components/Nav";
import { LoadError } from "@/components/LoadError";
import { SkCards } from "@/components/Skeleton";
import BackButton from "@/components/BackButton";
import FeatureGate from "@/components/FeatureGate";

/**
 * Book shelves.
 *
 * Books are resources with `type=book`, so they keep the same card, the same
 * reader and the same Premium gate. This page is only the shelf index:
 * Psychology, Philosophy, Engineering, Computer science. Only public-domain or
 * permission-granted titles are hosted; the rest link out.
 */
export default function BooksPage() {
  return (
    <FeatureGate feature="books">
      <BookShelves />
    </FeatureGate>
  );
}

function BookShelves() {
  const [tree, setTree] = useState<CategoryNode[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    get<CategoryNode[]>("/categories/tree")
      .then(setTree)
      .catch(() => setFailed(true));
  }, []);

  const root = tree?.find((c) => c.slug === "books") ?? null;

  return (
    <main className="page">
      <MobileHeader title="Books" />
      <BackButton fallback="/" />

      <header style={{ marginBottom: 24 }}>
        <span className="eyebrow">Library · books</span>
        <h1 className="display page-title">Books worth keeping</h1>
        <p className="muted" style={{ maxWidth: 620 }}>
          Psychology, philosophy, engineering and computer science titles with author, edition and ISBN
          on every page. Open-licensed and public-domain books are hosted here; anything else links to
          the publisher instead.
        </p>
        {root && (
          <p className="mono" style={{ fontSize: 12 }}>
            {root.resourceCount.toLocaleString("en-US")} books ·{" "}
            <Link href="/resources?type=book">browse every shelf</Link>
          </p>
        )}
      </header>

      {failed ? (
        <LoadError title="We couldn't load the book shelves" onRetry={() => window.location.reload()} />
      ) : tree === null ? (
        <SkCards n={4} grid="res-grid" label="Loading the shelves" />
      ) : !root || root.children.length === 0 ? (
        <div className="dark-panel res-empty">
          <BookMarked size={26} style={{ color: "hsl(var(--primary))" }} />
          <h3>No books yet</h3>
          <p className="muted">
            Books appear here once a title is uploaded with its author and edition. Only material we may
            distribute is hosted.
          </p>
          <Link href="/resources" className="btn">
            Browse the whole library <ArrowRight size={13} />
          </Link>
        </div>
      ) : (
        <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}>
          {root.children.map((shelf) => (
            <Link
              key={shelf.id}
              href={`/resources?category=${shelf.slug}`}
              className="dark-panel"
              style={{ padding: 18, textDecoration: "none", color: "inherit" }}
            >
              <div style={{ fontSize: 26 }}>{shelf.icon || "📖"}</div>
              <h2 style={{ fontSize: 17, margin: "8px 0 4px" }}>{shelf.name}</h2>
              <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
                {shelf.resourceCount.toLocaleString("en-US")} title
                {shelf.resourceCount === 1 ? "" : "s"}
              </p>
              <span className="mono" style={{ fontSize: 11, marginTop: 10, display: "inline-block" }}>
                Open shelf <ArrowRight size={10} style={{ verticalAlign: "middle" }} />
              </span>
            </Link>
          ))}
        </div>
      )}
    </main>
  );
}
