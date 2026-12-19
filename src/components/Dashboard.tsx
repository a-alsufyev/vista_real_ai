import React from "react";
import { useStore } from "../store";
import { translations, labelFromKey } from "../translations";
import { 
  Users, 
  Home, 
  Handshake, 
  Loader2
} from "lucide-react";
import { motion } from "motion/react";

function parseActivityDate(value: unknown): Date | null {
  if (value == null) return null;
  const raw = String(value).trim();
  if (!raw || raw === "null" || raw === "undefined") return null;

  const direct = new Date(raw);
  if (!Number.isNaN(direct.getTime())) return direct;

  const normalized = new Date(raw.replace(" ", "T"));
  return Number.isNaN(normalized.getTime()) ? null : normalized;
}

function fillTemplate(template: string, values: Record<string, string>) {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");
}

function formatActivityTime(
  date: Date,
  labels: { minutes: string; hours: string; days: string }
): string | null {
  const timestamp = date.getTime();
  if (Number.isNaN(timestamp)) return null;

  const diffMs = Date.now() - timestamp;
  const diffMins = Math.round(diffMs / 60000);
  const diffHours = Math.round(diffMs / 3600000);
  const diffDays = Math.round(diffMs / 86400000);
  if ([diffMins, diffHours, diffDays].some((value) => Number.isNaN(value))) return null;

  if (diffMins < 60) return fillTemplate(labels.minutes, { count: String(diffMins) });
  if (diffHours < 24) return fillTemplate(labels.hours, { count: String(diffHours) });
  return fillTemplate(labels.days, { count: String(diffDays) });
}

export default function Dashboard() {
  const { language, token } = useStore();
  const t = translations[language];
  const [activities, setActivities] = React.useState<any[]>([]);
  const [counts, setCounts] = React.useState({ clients: 0, properties: 0, deals: 0 });
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    if (!token || token === "null" || token === "undefined") return;
    
    const fetchData = async () => {
      try {
        const [leadsRes, propsRes, dealsRes] = await Promise.all([
          fetch("/api/leads", { headers: { Authorization: `Bearer ${token}` } }),
          fetch("/api/properties", { headers: { Authorization: `Bearer ${token}` } }),
          fetch("/api/deals", { headers: { Authorization: `Bearer ${token}` } })
        ]);

        if (leadsRes.status === 401 || propsRes.status === 401 || dealsRes.status === 401) {
          useStore.getState().logout();
          return;
        }

        const leads = await leadsRes.json().catch(() => []);
        const properties = await propsRes.json().catch(() => []);
        const deals = await dealsRes.json().catch(() => []);

        // Ensure we have arrays to avoid .map or .length errors
        const safeLeads = Array.isArray(leads) ? leads : [];
        const safeProperties = Array.isArray(properties) ? properties : [];
        const safeDeals = Array.isArray(deals) ? deals : [];

        setCounts({
          clients: safeLeads.length,
          properties: safeProperties.length,
          deals: safeDeals.length
        });

        const allActivities = [
          ...safeLeads.flatMap((l: any) => {
            const rawDate = parseActivityDate(l.createdAt);
            if (!rawDate) return [];
            return [{
              id: `client-${l.id}`,
              type: "client" as const,
              name: l.name,
              city: l.city,
              rawDate,
              icon: Users,
            }];
          }),
          ...safeProperties.flatMap((p: any) => {
            const rawDate = parseActivityDate(p.createdAt);
            if (!rawDate) return [];
            return [{
              id: `prop-${p.id}`,
              type: "property" as const,
              title: p.title,
              city: p.city,
              rawDate,
              icon: Home,
            }];
          }),
          ...safeDeals.flatMap((d: any) => {
            const rawDate = parseActivityDate(d.createdAt);
            if (!rawDate) return [];
            return [{
              id: `deal-${d.id}`,
              type: "deal" as const,
              property: d.property_title,
              stage: d.stage,
              rawDate,
              icon: Handshake,
            }];
          }),
        ];

        allActivities.sort((a, b) => b.rawDate.getTime() - a.rawDate.getTime());
        setActivities(allActivities.slice(0, 5));
      } catch (err) {
        console.error("Failed to fetch dashboard data:", err);
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, [token]);

  const timeLabels = {
    minutes: t.activity_minutes_ago,
    hours: t.activity_hours_ago,
    days: t.activity_days_ago,
  };

  const activityMessage = (activity: any) => {
    const unknown = t.activity_unknown;
    if (activity.type === "client") {
      return fillTemplate(t.activity_new_client, {
        name: activity.name || unknown,
        city: activity.city || unknown,
      });
    }
    if (activity.type === "property") {
      return fillTemplate(t.activity_new_property, {
        title: activity.title || unknown,
        city: activity.city || unknown,
      });
    }
    return fillTemplate(t.activity_deal_stage, {
      property: activity.property || unknown,
      stage: labelFromKey(t as Record<string, string>, "stage_", activity.stage) || unknown,
    });
  };

  const stats = [
    { label: t.new_leads, value: (counts.clients ?? 0).toString(), icon: Users, color: "bg-blue-50 text-blue-600" },
    { label: t.total_properties, value: (counts.properties ?? 0).toString(), icon: Home, color: "bg-violet-50 text-violet-600" },
    { label: t.active_deals, value: (counts.deals ?? 0).toString(), icon: Handshake, color: "bg-emerald-50 text-emerald-600" },
  ];

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {stats.map((stat, i) => (
          <motion.div
            key={stat.label}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.1 }}
            className="bg-white p-6 rounded-2xl border border-[#E5E7EB] hover:shadow-lg transition-shadow"
          >
            <div className={`p-3 rounded-xl inline-flex mb-4 ${stat.color}`}>
              <stat.icon size={24} />
            </div>
            <div className="text-3xl font-bold mb-1">{stat.value}</div>
            <div className="text-sm text-[#6B7280] font-medium">{stat.label}</div>
          </motion.div>
        ))}
      </div>

      <div className="bg-white rounded-2xl border border-[#E5E7EB] p-8">
        <h2 className="text-xl font-bold mb-8">{t.recent_activity}</h2>
        <div className="space-y-6">
          {loading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="animate-spin text-[#10B981]" size={24} />
            </div>
          ) : activities.length === 0 ? (
            <div className="text-center py-8 text-[#9CA3AF] text-sm">{t.no_recent_activity}</div>
          ) : (
            activities.map((activity) => {
              const timeLabel = formatActivityTime(activity.rawDate, timeLabels);
              if (!timeLabel) return null;
              return (
                <div key={activity.id} className="flex gap-4">
                  <div className="w-10 h-10 rounded-full bg-[#F3F4F6] flex items-center justify-center text-[#6B7280] shrink-0">
                    <activity.icon size={18} />
                  </div>
                  <div>
                    <div className="text-sm font-medium leading-snug">{activityMessage(activity)}</div>
                    <div className="text-xs text-[#9CA3AF] mt-1">{timeLabel}</div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
