import { useState, type FormEvent } from "react";
import {
  AlertCircle,
  MapPin,
  ShieldCheck,
  Sparkles,
  Utensils,
  Wallet,
} from "lucide-react";
import { createEvalSession } from "../lib/api";
import {
  ALLERGEN_OPTIONS,
  CITY_OPTIONS,
  DIET_OPTIONS,
  type DietType,
  type UserProfile,
} from "../types/api";

interface OnboardingViewProps {
  onAuthenticated: (token: string, user: UserProfile) => void;
}

export function OnboardingView({ onAuthenticated }: OnboardingViewProps) {
  const [diet, setDiet] = useState<DietType>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [city, setCity] = useState<string>("Bengaluru");
  const [budgetInput, setBudgetInput] = useState<string>("500");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (allergen: string) => {
    setAllergens((prev) =>
      prev.includes(allergen)
        ? prev.filter((item) => item !== allergen)
        : [...prev, allergen],
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    let budget: number | null = null;
    if (budgetInput.trim().length > 0) {
      const parsed = Number(budgetInput.trim());
      if (!Number.isInteger(parsed) || parsed <= 0) {
        setError("Please enter a valid positive whole-number budget in ₹, or leave blank.");
        return;
      }
      budget = parsed;
    }

    setIsSubmitting(true);
    try {
      const session = await createEvalSession({
        diet,
        allergens,
        city,
        budget,
      });
      onAuthenticated(session.token, session.user);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to start session. Please verify the backend server is running.",
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#faf8f5] flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-2xl bg-white rounded-3xl shadow-sm border border-stone-200 overflow-hidden">
        <div className="bg-gradient-to-br from-[#f0551d] to-[#d9430f] px-6 py-8 sm:px-10 text-white">
          <div className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-xs font-medium mb-4">
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            Powered by MCP &amp; Gemini
          </div>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">
            Twiggy Genie
          </h1>
          <p className="mt-2 text-white/90 text-sm sm:text-base max-w-lg">
            Order food naturally with strict server-enforced dietary, allergen,
            and human-approval guardrails. Set your preferences to create an
            isolated session.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="p-6 sm:p-10 space-y-7">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
            >
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {/* Diet Preference */}
          <fieldset>
            <legend className="flex items-center gap-2 text-sm font-semibold text-stone-800 mb-3">
              <Utensils className="w-4 h-4 text-[#f0551d]" aria-hidden="true" />
              Dietary Preference
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {DIET_OPTIONS.map((option) => {
                const selected = diet === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setDiet(option.value)}
                    className={`text-left rounded-2xl border p-4 transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#f0551d]/40 ${
                      selected
                        ? "border-[#f0551d] bg-[#fff4ee] shadow-xs"
                        : "border-stone-200 hover:border-stone-300 bg-white"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-stone-900">
                        {option.label}
                      </span>
                      <span
                        className={`h-2.5 w-2.5 rounded-full ${
                          selected ? "bg-[#f0551d]" : "bg-stone-200"
                        }`}
                      />
                    </div>
                    <p className="mt-1 text-xs text-stone-600">
                      {option.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </fieldset>

          {/* Allergens */}
          <fieldset>
            <legend className="flex items-center gap-2 text-sm font-semibold text-stone-800 mb-2">
              <ShieldCheck className="w-4 h-4 text-emerald-600" aria-hidden="true" />
              Allergens to Exclude
              <span className="text-xs font-normal text-stone-500">
                (enforced by backend)
              </span>
            </legend>
            <div className="flex flex-wrap gap-2 mt-2">
              {ALLERGEN_OPTIONS.map((allergen) => {
                const selected = allergens.includes(allergen);
                const label = allergen.replace("_", " ");
                return (
                  <button
                    key={allergen}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => toggleAllergen(allergen)}
                    className={`capitalize rounded-full px-3.5 py-1.5 text-sm font-medium border transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-emerald-500/40 ${
                      selected
                        ? "border-emerald-600 bg-emerald-600 text-white"
                        : "border-stone-200 bg-stone-50 text-stone-700 hover:border-stone-300"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </fieldset>

          {/* City & Budget */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="onboarding-city"
                className="flex items-center gap-2 text-sm font-semibold text-stone-800 mb-2"
              >
                <MapPin className="w-4 h-4 text-[#f0551d]" aria-hidden="true" />
                City
              </label>
              <select
                id="onboarding-city"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 text-sm text-stone-900 focus:border-[#f0551d] focus:outline-none focus:ring-2 focus:ring-[#f0551d]/20"
              >
                {CITY_OPTIONS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-stone-500">
                Currently available cities: Bengaluru, Chennai, Delhi, Hyderabad, Mumbai, and Pune.
              </p>
            </div>

            <div>
              <label
                htmlFor="onboarding-budget"
                className="flex items-center gap-2 text-sm font-semibold text-stone-800 mb-2"
              >
                <Wallet className="w-4 h-4 text-amber-600" aria-hidden="true" />
                Default Budget (₹, optional)
              </label>
              <input
                id="onboarding-budget"
                type="number"
                min={1}
                step={1}
                value={budgetInput}
                onChange={(e) => setBudgetInput(e.target.value)}
                placeholder="e.g. 500"
                className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 text-sm text-stone-900 focus:border-[#f0551d] focus:outline-none focus:ring-2 focus:ring-[#f0551d]/20"
              />
              <p className="mt-1 text-xs text-stone-500">
                Warning threshold only. Totals over ₹2,000 always require extra approval.
              </p>
            </div>
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#f0551d] px-5 py-3.5 text-sm font-semibold text-white shadow-xs hover:bg-[#d9430f] disabled:opacity-60 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <Sparkles className="w-4 h-4" aria-hidden="true" />
            {isSubmitting ? "Starting isolated session..." : "Start Ordering with Genie"}
          </button>
        </form>
      </div>
    </main>
  );
}
