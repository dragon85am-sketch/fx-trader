import { NextResponse } from "next/server";

// Keep this endpoint request-time only. In Preview, database credentials
// may intentionally be absent; importing the admin client at build time
// must not prevent Next.js from collecting route metadata.
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  // Fail closed without creating a privileged client or touching data.
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ||
      !process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()) {
    return NextResponse.json(
      { success: false, inserted: 0, error: "Service unavailable" },
      { status: 503 }
    );
  }

  const cronSecret = process.env.CRON_SECRET;
  const authorization = req.headers.get("authorization");
  const validCron =
    !!cronSecret && authorization === `Bearer ${cronSecret}`;

  if (!validCron) {
    const { requireAdmin } = await import("@/lib/auth");
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;
  }

 const events = [
  {
    date: "2026-06-16",
    time: "14:30",
    currency: "USD",
    country: "US",
    impact: "HIGH",
    title: "Retail Sales m/m",
    actual: "-",
    forecast: "0.4%",
    previous: "0.1%",
  },

  {
    date: "2026-06-17",
    time: "20:00",
    currency: "USD",
    country: "US",
    impact: "HIGH",
    title: "FOMC Interest Rate Decision",
    actual: "-",
    forecast: "4.50%",
    previous: "4.50%",
  },

  {
    date: "2026-06-18",
    time: "14:30",
    currency: "USD",
    country: "US",
    impact: "HIGH",
    title: "Initial Jobless Claims",
    actual: "-",
    forecast: "220K",
    previous: "218K",
  },

  {
    date: "2026-06-11",
    time: "14:30",
    currency: "USD",
    country: "US",
    impact: "HIGH",
    title: "Core CPI m/m",
    actual: "-",
    forecast: "0.3%",
    previous: "0.4%",
  },

  {
    date: "2026-06-11",
    time: "14:30",
    currency: "USD",
    country: "US",
    impact: "HIGH",
    title: "CPI y/y",
    actual: "-",
    forecast: "3.4%",
    previous: "3.5%",
  },

  // <-- TU DODAJ NFP
  {
    date: "2026-06-19",
    time: "14:30",
    currency: "USD",
    country: "US",
    impact: "HIGH",
    title: "Non-Farm Payrolls",
    actual: "-",
    forecast: "185K",
    previous: "177K",
  },
];

  // Authorization is unchanged. Initialize the admin module only now,
  // when a permitted request actually needs it.
  const { supabaseAdmin } = await import("@/lib/supabaseAdmin");
  const { data, error } = await supabaseAdmin
    .from("economic_events")
    .insert(events)
    .select();

  return NextResponse.json({
    success: !error,
    inserted: data?.length ?? 0,
    error,
  });
}
