"use client";

import Link from "next/link";
import { EXPLORE_THEMES, getExploreThemeHref } from "@/app/lib/exploreThemes";

export default function ExplorePage() {
  return (
    <main className="min-h-screen bg-black text-white p-8 flex-1">
      
        <section className="mb-12">
          <h2 className="text-2xl font-bold mb-2">Explore Ambience</h2>
          <p className="text-gray-400">
            Discover curated music collections for every work mode
          </p>
        </section>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {EXPLORE_THEMES.map((category) => (
            <Link key={category.slug} href={getExploreThemeHref(category)}>
              <div
                className={`${category.cardColor} h-64 rounded-xl overflow-hidden cursor-pointer transform transition hover:scale-105 hover:shadow-2xl flex items-center justify-center`}
              >
                <h3 className="text-4xl font-bold text-white">{category.title}</h3>
              </div>
            </Link>
          ))}
        </div>
    
    </main>
  );
}
