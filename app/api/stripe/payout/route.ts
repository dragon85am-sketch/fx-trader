import { NextResponse } from "next/server";
import Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";


export async function POST(req: Request) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const { amount } = await req.json();

    const user = await prisma.user.findUnique({
      where: { id: auth.user.userId },
      select: {
        stripeAccountId: true,
      },
    });

    if (!user?.stripeAccountId) {
      return NextResponse.json(
        { error: "Brak konta Stripe" },
        { status: 400 }
      );
    }

    // 💸 transfer (ważne: amount w centach)
    const stripeSecretKey = process.env.STRIPE_SECRET_KEY;
    if (!stripeSecretKey) {
      throw new Error("Brak STRIPE_SECRET_KEY w zmiennych środowiskowych");
    }
    const stripe = new Stripe(stripeSecretKey);

    const transfer = await stripe.transfers.create({
      amount: amount * 100,
      currency: "eur",
      destination: user.stripeAccountId,
    });

    return NextResponse.json({
      ok: true,
      transfer,
    });
  } catch (error) {
    console.error("PAYOUT ERROR:", error);

    return NextResponse.json(
      { error: "Błąd wypłaty" },
      { status: 500 }
    );
  }
}
