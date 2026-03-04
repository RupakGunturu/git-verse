import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";

// ─── Demo Data Generator ────────────────────────────────────
// Produces synthetic developers so the city renders even with an empty DB.
function generateDemoDevs(count = 120) {
  const LANGUAGES = [
    "TypeScript", "JavaScript", "Python", "Rust", "Go", "Java",
    "C++", "Ruby", "Swift", "Kotlin", "PHP", "C#", "Dart", "Shell",
    "Elixir", "Scala", "Haskell", "Lua", "R", "Julia",
  ];
  const NAMES = [
    "Ada Lovelace", "Linus Torvalds", "Grace Hopper", "Alan Turing",
    "Margaret Hamilton", "Dennis Ritchie", "Guido van Rossum", "Brendan Eich",
    "James Gosling", "Bjarne Stroustrup", "Rob Pike", "Ken Thompson",
    "Tim Berners-Lee", "Barbara Liskov", "Vint Cerf", "Donald Knuth",
    "John Carmack", "Fabrice Bellard", "Anders Hejlsberg", "Yukihiro Matsumoto",
    "Ryan Dahl", "Evan You", "Dan Abramov", "Rich Harris", "Theo Browne",
    "TJ Holowaychuk", "Sindre Sorhus", "Guillermo Rauch", "Sebastian McKenzie",
    "Matteo Collina", "Antirez", "Mitchell Hashimoto", "Solomon Hykes",
    "Kelsey Hightower", "Jessica Kerr", "Sarah Drasner", "Addy Osmani",
    "Wes Bos", "Kent C. Dodds", "Jason Miller", "Tanner Linsley",
    "Lee Robinson", "Vercel Bot", "Anthony Fu", "Patak Dev",
    "Devon Govett", "Mark Erikson", "Brandon Roberts", "Nadia Eghbal",
    "Cassidy Williams", "Scott Hanselman", "David Heinemeier Hansson",
    "Taylor Otwell", "Jose Valim", "Chris Lattner", "Jordan Walke",
    "Sebastian Markbage", "Andrew Clark", "Brian Vaughn", "Luna Ruan",
    "Dominik Dorfmeister", "Tanner Linsley", "Kent C Dodds", "Josh Comeau",
    "Fireship Jeff", "Primeagen", "TheoB", "Ben Awad", "Traversy Media",
    "Caleb Curry", "CodeBullet", "Tsoding", "George Hotz", "Lex Fridman",
    "Andrej Karpathy", "Pieter Levels", "Marc Lou", "Danny Postma",
    "Tony Dinh", "Dax Raad", "T3 Stack Dev", "Next.js Wizard",
    "SSR Mastermind", "API Architect", "Cloud Native", "DevOps Hero",
    "ML Engineer", "Data Scientist", "Security Expert", "Game Dev Pro",
    "React Native Lead", "Flutter Master", "iOS Craftsman", "Android Builder",
    "Rust Evangelist", "Go Guru", "Python Maestro", "Java Champion",
    "C++ Wizard", "Ruby Artisan", "Elixir Alchemist", "Scala Spark",
    "Haskell Purist", "Lua Scripter", "R Analyst", "Julia Scientist",
    "GraphQL Pioneer", "gRPC Expert", "WebSocket Ninja", "Kafka Stream",
    "Redis Guru", "Postgres Pro", "MongoDB Master", "Docker Captain",
    "K8s Navigator", "Terraform Architect", "Ansible Playbook",
    "GitHub Actions", "CI/CD Pipeline", "Test Automation", "QA Engineer",
    "UX Researcher", "Design System", "A11y Advocate", "Perf Optimizer",
  ];

  function seededRand(seed: number) {
    let s = seed;
    return () => {
      s = (s * 16807 + 0) % 2147483647;
      return s / 2147483647;
    };
  }

  const devs = [];
  for (let i = 0; i < count; i++) {
    const rand = seededRand(i * 7919 + 42);
    const tier = i < 5 ? "legendary" : i < 20 ? "high" : i < 60 ? "mid" : "low";
    const contribBase =
      tier === "legendary" ? 8000 + rand() * 12000 :
      tier === "high"      ? 2000 + rand() * 6000 :
      tier === "mid"       ? 400 + rand() * 2000 :
                              50 + rand() * 400;
    const contributions = Math.round(contribBase);
    const totalStars =
      tier === "legendary" ? Math.round(50000 + rand() * 150000) :
      tier === "high"      ? Math.round(5000 + rand() * 45000) :
      tier === "mid"       ? Math.round(100 + rand() * 5000) :
                              Math.round(rand() * 100);
    const publicRepos =
      tier === "legendary" ? Math.round(80 + rand() * 120) :
      tier === "high"      ? Math.round(40 + rand() * 80) :
      tier === "mid"       ? Math.round(10 + rand() * 40) :
                              Math.round(1 + rand() * 15);
    const nameIndex = i < NAMES.length ? i : Math.floor(rand() * NAMES.length);
    const login = NAMES[nameIndex].toLowerCase().replace(/[^a-z0-9]/g, "-").replace(/-+/g, "-");
    const lang = LANGUAGES[Math.floor(rand() * LANGUAGES.length)];
    const followers = Math.round(
      tier === "legendary" ? 10000 + rand() * 90000 :
      tier === "high"      ? 1000 + rand() * 9000 :
      tier === "mid"       ? 50 + rand() * 1000 :
                              rand() * 50
    );
    const years = Math.max(1, Math.round(2 + rand() * 12));
    const contributionYears = Array.from({ length: years }, (_, y) => 2024 - y);

    devs.push({
      id: i + 1,
      github_login: login,
      name: NAMES[nameIndex],
      avatar_url: `https://api.dicebear.com/7.x/identicon/svg?seed=${login}`,
      contributions,
      total_stars: totalStars,
      public_repos: publicRepos,
      primary_language: lang,
      rank: i + 1,
      claimed: rand() > 0.7,
      kudos_count: Math.round(rand() * 200),
      visit_count: Math.round(rand() * 5000),
      contributions_total: Math.round(contributions * (1.5 + rand() * 3)),
      contribution_years: contributionYears,
      total_prs: Math.round(contributions * 0.3 * rand()),
      total_reviews: Math.round(contributions * 0.15 * rand()),
      repos_contributed_to: Math.round(publicRepos * 0.4 * rand()),
      followers,
      following: Math.round(followers * (0.1 + rand() * 0.5)),
      organizations_count: Math.round(rand() * 8),
      account_created_at: new Date(Date.now() - years * 365.25 * 24 * 60 * 60 * 1000).toISOString(),
      current_streak: Math.round(rand() * 200),
      active_days_last_year: Math.round(50 + rand() * 300),
      language_diversity: Math.round(1 + rand() * 12),
      app_streak: Math.round(rand() * 30),
      rabbit_completed: rand() > 0.9,
      district: null,
      district_chosen: false,
      owned_items: [] as string[],
      custom_color: null as string | null,
      billboard_images: [] as string[],
      achievements: [] as string[],
      loadout: null,
      active_raid_tag: null,
      raid_xp: 0,
      current_week_contributions: Math.round(rand() * 80),
      current_week_kudos_given: 0,
      current_week_kudos_received: 0,
    });
  }
  return devs;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const from = Math.max(0, parseInt(searchParams.get("from") ?? "0", 10));
  const to = Math.min(
    from + 1000,
    parseInt(searchParams.get("to") ?? "500", 10)
  );

  const sb = getSupabaseAdmin();

  // Round 1: devs + stats in parallel
  const [devsResult, statsResult] = await Promise.all([
    sb
      .from("developers")
      .select(
        "id, github_login, name, avatar_url, contributions, total_stars, public_repos, primary_language, rank, claimed, kudos_count, visit_count, contributions_total, contribution_years, total_prs, total_reviews, repos_contributed_to, followers, following, organizations_count, account_created_at, current_streak, active_days_last_year, language_diversity, app_streak, rabbit_completed, district, district_chosen"
      )
      .order("rank", { ascending: true })
      .range(from, to - 1),
    sb.from("city_stats").select("*").eq("id", 1).single(),
  ]);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const devs = (devsResult.data ?? []) as Record<string, any>[];
  const devIds = devs.map((d: Record<string, any>) => d.id);

  // Fallback: return demo data when DB is empty so the city renders
  if (devIds.length === 0) {
    const demoDevs = generateDemoDevs(120);
    return NextResponse.json(
      {
        developers: demoDevs,
        stats: { total_developers: demoDevs.length, total_contributions: demoDevs.reduce((s, d) => s + d.contributions, 0) },
        demo: true,
      },
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" } }
    );
  }

  // Round 2: purchases + customizations + achievements + raid tags in parallel
  const [purchasesResult, giftPurchasesResult, customizationsResult, achievementsResult, raidTagsResult] = await Promise.all([
    sb
      .from("purchases")
      .select("developer_id, item_id")
      .in("developer_id", devIds)
      .is("gifted_to", null)
      .eq("status", "completed"),
    sb
      .from("purchases")
      .select("gifted_to, item_id")
      .in("gifted_to", devIds)
      .eq("status", "completed"),
    sb
      .from("developer_customizations")
      .select("developer_id, item_id, config")
      .in("developer_id", devIds)
      .in("item_id", ["custom_color", "billboard", "loadout"]),
    sb
      .from("developer_achievements")
      .select("developer_id, achievement_id")
      .in("developer_id", devIds),
    sb
      .from("raid_tags")
      .select("building_id, attacker_login, tag_style, expires_at")
      .in("building_id", devIds)
      .eq("active", true),
  ]);

  // Build owned items map (direct purchases + received gifts)
  const ownedItemsMap: Record<number, string[]> = {};
  for (const row of purchasesResult.data ?? []) {
    if (!ownedItemsMap[row.developer_id]) ownedItemsMap[row.developer_id] = [];
    ownedItemsMap[row.developer_id].push(row.item_id);
  }
  for (const row of giftPurchasesResult.data ?? []) {
    const devId = row.gifted_to as number;
    if (!ownedItemsMap[devId]) ownedItemsMap[devId] = [];
    ownedItemsMap[devId].push(row.item_id);
  }

  // Build customization maps
  const customColorMap: Record<number, string> = {};
  const billboardImagesMap: Record<number, string[]> = {};
  const loadoutMap: Record<number, { crown: string | null; roof: string | null; aura: string | null }> = {};
  for (const row of customizationsResult.data ?? []) {
    const config = row.config as Record<string, unknown>;
    if (row.item_id === "custom_color" && typeof config?.color === "string") {
      customColorMap[row.developer_id] = config.color;
    }
    if (row.item_id === "billboard") {
      if (Array.isArray(config?.images)) {
        billboardImagesMap[row.developer_id] = config.images as string[];
      } else if (typeof config?.image_url === "string") {
        billboardImagesMap[row.developer_id] = [config.image_url];
      }
    }
    if (row.item_id === "loadout") {
      loadoutMap[row.developer_id] = {
        crown: (config?.crown as string) ?? null,
        roof: (config?.roof as string) ?? null,
        aura: (config?.aura as string) ?? null,
      };
    }
  }

  // Build achievements map
  const achievementsMap: Record<number, string[]> = {};
  for (const row of achievementsResult.data ?? []) {
    if (!achievementsMap[row.developer_id]) achievementsMap[row.developer_id] = [];
    achievementsMap[row.developer_id].push(row.achievement_id);
  }

  // Build raid tags map (1 active tag per building)
  const raidTagMap: Record<number, { attacker_login: string; tag_style: string; expires_at: string }> = {};
  for (const row of raidTagsResult.data ?? []) {
    raidTagMap[row.building_id] = {
      attacker_login: row.attacker_login,
      tag_style: row.tag_style,
      expires_at: row.expires_at,
    };
  }

  // Merge everything
  const developersWithItems = devs.map((dev) => ({
    ...dev,
    kudos_count: dev.kudos_count ?? 0,
    visit_count: dev.visit_count ?? 0,
    owned_items: ownedItemsMap[dev.id] ?? [],
    custom_color: customColorMap[dev.id] ?? null,
    billboard_images: billboardImagesMap[dev.id] ?? [],
    achievements: achievementsMap[dev.id] ?? [],
    loadout: loadoutMap[dev.id] ?? null,
    app_streak: dev.app_streak ?? 0,
    raid_xp: dev.raid_xp ?? 0,
    current_week_contributions: dev.current_week_contributions ?? 0,
    current_week_kudos_given: dev.current_week_kudos_given ?? 0,
    current_week_kudos_received: dev.current_week_kudos_received ?? 0,
    active_raid_tag: raidTagMap[dev.id] ?? null,
    rabbit_completed: dev.rabbit_completed ?? false,
  }));

  return NextResponse.json(
    {
      developers: developersWithItems,
      stats: statsResult.data ?? {
        total_developers: 0,
        total_contributions: 0,
      },
    },
    {
      headers: {
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
      },
    }
  );
}
