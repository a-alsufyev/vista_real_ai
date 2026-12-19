import React from "react";
import { motion } from "motion/react";
import { Mail, Lock, User, ArrowRight, ShieldCheck, Zap, Loader2, Globe } from "lucide-react";
import { useStore } from "../store";
import { translations } from "../translations";

interface AuthScreenProps {
  onSuccess: (token: string, user: any, ephemeral?: boolean) => void;
}

const COUNTRIES = ["Georgia", "Armenia", "Kazakhstan"] as const;
const AUTH_LANGUAGES = ["en", "ru", "ka", "hy", "kk"] as const;

function countryForLanguage(language: string) {
  if (language === "hy") return "Armenia";
  if (language === "kk") return "Kazakhstan";
  if (language === "ka") return "Georgia";
  return null;
}

export default function AuthScreen({ onSuccess }: AuthScreenProps) {
  const { language, setLanguage } = useStore();
  const t = translations[language as keyof typeof translations] || translations.en;
  const [isLogin, setIsLogin] = React.useState(true);
  const [email, setEmail] = React.useState("");
  const [name, setName] = React.useState("");
  const [country, setCountry] = React.useState("Georgia");
  const [password, setPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [error, setError] = React.useState("");
  const [isLoading, setIsLoading] = React.useState(false);
  const [demoLoading, setDemoLoading] = React.useState(false);
  const [showDemoCountry, setShowDemoCountry] = React.useState(false);
  const [demoCountry, setDemoCountry] = React.useState("Georgia");

  const countryLabel = (value: string) => {
    if (value === "Armenia") return t.country_armenia;
    if (value === "Kazakhstan") return t.country_kazakhstan;
    return t.country_georgia;
  };

  const openDemo = async (selectedCountry: string) => {
    setError("");
    setDemoLoading(true);
    try {
      const res = await fetch("/api/auth/demo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ country: selectedCountry }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t.demo_failed);
      onSuccess(data.token, data.user, true);
    } catch (err: any) {
      console.error("Demo sandbox error:", err);
      setError(err.message);
    } finally {
      setDemoLoading(false);
    }
  };

  const startDemo = () => {
    const languageCountry = countryForLanguage(language);
    if (languageCountry) {
      void openDemo(languageCountry);
      return;
    }
    setDemoCountry("Georgia");
    setShowDemoCountry(true);
  };

  const validateEmail = (email: string) => {
    return String(email)
      .toLowerCase()
      .match(
        /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/
      );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    
    if (!validateEmail(email)) {
      setError(t.invalid_email);
      return;
    }

    if (password.length < 6) {
      setError(t.password_short);
      return;
    }

    if (!isLogin && password !== confirmPassword) {
      setError(t.passwords_mismatch);
      return;
    }

    setIsLoading(true);
    try {
      const endpoint = isLogin ? "/api/auth/login" : "/api/auth/register";
      const payload = isLogin ? { email, password } : { email, password, name, country };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t.auth_failed);
      
      onSuccess(data.token, data.user, !!data.user?.ephemeral || !!data.ephemeral);
    } catch (err: any) {
      console.error("Auth error:", err);
      setError(err.message);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F9FAFB] flex flex-col lg:flex-row">
      {/* Left Side - Branding */}
      <div className="hidden lg:flex lg:w-1/2 bg-[#111827] p-12 flex-col justify-between relative overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-[#10B981] rounded-full blur-[120px] opacity-20 -translate-y-1/2 translate-x-1/2" />
        <div className="absolute bottom-0 left-0 w-96 h-96 bg-blue-600 rounded-full blur-[120px] opacity-10 translate-y-1/2 -translate-x-1/2" />
        
        <div className="relative z-10">
          <div className="text-2xl font-bold text-[#10B981] mb-12">VistaReal<span className="text-white">AI</span></div>
          <h1 className="text-6xl font-bold text-white leading-tight tracking-tight mb-6">
            {t.auth_headline_1} <br />
            <span className="text-[#10B981]">{t.auth_headline_2}</span> <br />
            {t.auth_headline_3}
          </h1>
          <p className="text-[#9CA3AF] text-lg max-w-md leading-relaxed">
            {t.auth_subhead}
          </p>
        </div>

        <div className="relative z-10 grid grid-cols-2 gap-8">
          <div className="space-y-2">
            <div className="text-white font-bold flex items-center gap-2">
              <ShieldCheck className="text-[#10B981]" size={20} />
              {t.secure_saas}
            </div>
            <p className="text-[#6B7280] text-sm">{t.security_text}</p>
          </div>
          <div className="space-y-2">
            <div className="text-white font-bold flex items-center gap-2">
              <Zap className="text-[#10B981]" size={20} />
              {t.ai_powered}
            </div>
            <p className="text-[#6B7280] text-sm">{t.ai_powered_text}</p>
          </div>
        </div>
      </div>

      {/* Right Side - Form */}
      <div className="flex-1 flex items-center justify-center p-8">
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full max-w-md space-y-8"
        >
          <div className="flex items-center justify-end gap-2">
            {AUTH_LANGUAGES.map((lang) => {
              const flagCodes: Record<string, string> = { en: "gb", ru: "ru", ka: "ge", hy: "am", kk: "kz" };
              return (
                <button
                  key={lang}
                  type="button"
                  onClick={() => setLanguage(lang)}
                  className={`p-1 rounded-lg transition-all ${language === lang ? "bg-[#111827] ring-2 ring-[#10B981]" : "opacity-40 hover:opacity-100"}`}
                  title={lang.toUpperCase()}
                >
                  <img
                    src={`https://flagcdn.com/w40/${flagCodes[lang]}.png`}
                    alt={lang}
                    className="w-6 h-4 object-cover rounded-sm"
                    referrerPolicy="no-referrer"
                  />
                </button>
              );
            })}
          </div>

          <div className="text-center lg:text-left">
            <h2 className="text-3xl font-bold text-[#111827] mb-2">
              {isLogin ? t.welcome_back : t.create_account}
            </h2>
            <p className="text-[#6B7280] font-medium">
              {isLogin ? t.sign_in_dashboard : t.join_today}
            </p>
          </div>

          <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 shadow-sm flex flex-col gap-2.5">
            <div className="flex items-center gap-2 text-xs font-bold text-emerald-800">
              <Zap size={14} className="text-[#10B981] fill-[#10B981] animate-pulse" />
              {t.demo_access}
            </div>
            <p className="text-xs text-emerald-700 leading-normal">
              {t.demo_text}
            </p>
            <button
              type="button"
              onClick={startDemo}
              disabled={demoLoading || isLoading}
              className="w-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white py-2.5 px-4 rounded-xl text-xs font-semibold select-none cursor-pointer transition-colors duration-200 flex items-center justify-center gap-2 shadow-sm"
            >
              {demoLoading ? <Loader2 size={14} className="animate-spin" /> : null}
              {t.open_demo}
            </button>
          </div>

          {showDemoCountry && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/40">
              <div className="w-full max-w-sm bg-white rounded-2xl shadow-2xl p-6 space-y-4">
                <h3 className="text-lg font-bold text-[#111827]">{t.demo_country_title}</h3>
                <p className="text-sm text-[#6B7280]">{t.demo_country_text}</p>
                <select
                  value={demoCountry}
                  onChange={(e) => setDemoCountry(e.target.value)}
                  className="w-full px-4 py-3 bg-white border border-[#E5E7EB] rounded-xl focus:ring-2 focus:ring-[#10B981] focus:border-transparent outline-none"
                >
                  {COUNTRIES.map((c) => (
                    <option key={c} value={c}>{countryLabel(c)}</option>
                  ))}
                </select>
                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={() => setShowDemoCountry(false)}
                    disabled={demoLoading}
                    className="flex-1 px-4 py-2.5 border border-[#E5E7EB] rounded-xl text-sm font-semibold text-[#374151] hover:bg-[#F9FAFB]"
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="button"
                    onClick={() => void openDemo(demoCountry)}
                    disabled={demoLoading}
                    className="flex-1 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white rounded-xl text-sm font-semibold flex items-center justify-center gap-2"
                  >
                    {demoLoading ? <Loader2 size={14} className="animate-spin" /> : null}
                    {t.demo_country_continue}
                  </button>
                </div>
              </div>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-5">
            {!isLogin && (
              <div className="space-y-2">
                <label className="text-sm font-semibold text-[#374151]">{t.country}</label>
                <div className="relative">
                  <Globe className="absolute left-3 top-1/2 -translate-y-1/2 text-[#9CA3AF]" size={20} />
                  <select
                    value={country}
                    onChange={(e) => setCountry(e.target.value)}
                    className="w-full pl-11 pr-4 py-3 bg-white border border-[#E5E7EB] rounded-xl focus:ring-2 focus:ring-[#10B981] focus:border-transparent transition-all outline-none appearance-none"
                  >
                    {COUNTRIES.map(c => (
                      <option key={c} value={c}>{countryLabel(c)}</option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {!isLogin && (
              <div className="space-y-2">
                <label className="text-sm font-semibold text-[#374151]">{t.full_name}</label>
                <div className="relative">
                  <User className="absolute left-3 top-1/2 -translate-y-1/2 text-[#9CA3AF]" size={20} />
                  <input
                    type="text"
                    placeholder={t.name_placeholder}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full pl-11 pr-4 py-3 bg-white border border-[#E5E7EB] rounded-xl focus:ring-2 focus:ring-[#10B981] focus:border-transparent transition-all outline-none"
                  />
                </div>
              </div>
            )}

            <div className="space-y-2">
              <label className="text-sm font-semibold text-[#374151]">{t.email_address}</label>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 text-[#9CA3AF]" size={20} />
                <input
                  type="email"
                  required
                  placeholder="name@domain.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full pl-11 pr-4 py-3 bg-white border border-[#E5E7EB] rounded-xl focus:ring-2 focus:ring-[#10B981] focus:border-transparent transition-all outline-none"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-semibold text-[#374151]">{t.password}</label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-[#9CA3AF]" size={20} />
                <input
                  type="password"
                  required
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full pl-11 pr-4 py-3 bg-white border border-[#E5E7EB] rounded-xl focus:ring-2 focus:ring-[#10B981] focus:border-transparent transition-all outline-none"
                />
              </div>
            </div>

            {!isLogin && (
              <div className="space-y-2">
                <label className="text-sm font-semibold text-[#374151]">{t.confirm_password}</label>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-[#9CA3AF]" size={20} />
                  <input
                    type="password"
                    required
                    placeholder="••••••••"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="w-full pl-11 pr-4 py-3 bg-white border border-[#E5E7EB] rounded-xl focus:ring-2 focus:ring-[#10B981] focus:border-transparent transition-all outline-none"
                  />
                </div>
              </div>
            )}

            {error && (
              <div className="text-rose-600 text-xs font-bold bg-rose-50 p-3 rounded-lg border border-rose-100">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={isLoading}
              className="w-full bg-[#111827] text-white py-4 rounded-xl font-bold flex items-center justify-center gap-4 hover:bg-black transition-all shadow-xl shadow-gray-200 disabled:opacity-50"
            >
              {isLoading ? (
                <Loader2 className="animate-spin" size={20} />
              ) : (
                <>
                  {isLogin ? t.sign_in : t.create_account_btn}
                  <ArrowRight size={20} />
                </>
              )}
            </button>

            <div className="text-center">
              <button
                type="button"
                onClick={() => {
                  setIsLogin(!isLogin);
                  setError("");
                }}
                className="text-sm font-semibold text-[#10B981] hover:underline"
              >
                {isLogin ? t.no_account : t.have_account}
              </button>
            </div>
          </form>

          <p className="text-center text-xs text-gray-500 max-w-xs mx-auto leading-relaxed">
            {t.terms}
          </p>
        </motion.div>
      </div>
    </div>
  );
}
