import { getDb, setCors } from "./_lib.js";

function toSummary(doc) {
  const d = doc.data() || {};
  return {
    bookingId: doc.id,
    passCode: d.passCode || "",
    eventTitle: d.eventTitle || "",
    eventDate: d.eventDate || "",
    slotLabel: d.slotLabel || "",
    totalTickets: Number(d.totalTickets || 0),
    checkedIn: Boolean(d.checkedIn)
  };
}

export default async function handler(req, res) {
  setCors(res, req);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    const raw = String(req.body?.query || "").trim();
    if (!raw || raw.length < 4) {
      return res.status(400).json({ error: "Enter a Pass Code (e.g. MMM-A1B2C3), Booking ID, or Phone Number." });
    }

    const db = getDb();
    const upper = raw.toUpperCase();
    const digits = raw.replace(/\D/g, "");

    // 1. Exact Booking ID lookup
    const byId = await db.collection("event_bookings").doc(raw).get();
    if (byId.exists && byId.data()?.status === "paid") {
      return res.status(200).json({ matches: [toSummary(byId)] });
    }

    // 2. Pass Code lookup (e.g. MMM-A1B2C3)
    const byCode = await db
      .collection("event_bookings")
      .where("passCode", "==", upper)
      .limit(5)
      .get();
    if (!byCode.empty) {
      const paid = byCode.docs.filter((d) => d.data()?.status === "paid").map(toSummary);
      if (paid.length) return res.status(200).json({ matches: paid });
    }

    // 3. Phone number lookup (matches exact last-10-digits to support +91 / spaces)
    if (digits.length >= 10) {
      const last10 = digits.slice(-10);
      const snap = await db.collection("event_bookings").where("status", "==", "paid").limit(200).get();
      const matched = snap.docs
        .filter((d) => {
          const p = String(d.data()?.customer?.phone || "").replace(/\D/g, "");
          return p.length >= 10 && p.slice(-10) === last10;
        })
        .map(toSummary);
      if (matched.length) return res.status(200).json({ matches: matched.slice(0, 10) });
    }

    return res.status(404).json({ error: "No paid pass found. Please check your Pass Code or Phone Number." });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Could not search pass right now." });
  }
}
