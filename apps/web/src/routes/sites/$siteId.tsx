import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { sitesApi, crawlsApi, hostingApi, type DomainDnsCheck, type HostingBillingStatus } from "@/lib/api";
import { formatToMountainTime } from "@/lib/date";
import { parseCron, toCronExpression, type ScheduleFrequency, WEEKDAYS } from "@/lib/schedule";
import { ArrowLeft, Play, ExternalLink, Trash2, Download, Save, Globe2, UploadCloud, RefreshCw, CreditCard, Copy } from "lucide-react";
import { useEffect, useState } from "react";

export const Route = createFileRoute("/sites/$siteId")({
  component: SiteDetailPage,
});

function SiteDetailPage() {
  const { siteId } = Route.useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data, isLoading, error } = useQuery({
    queryKey: ["sites", siteId],
    queryFn: () => sitesApi.get(siteId),
    refetchInterval: 10000,
  });

  const { data: hostingData } = useQuery({
    queryKey: ["hosting", siteId],
    queryFn: () => hostingApi.get(siteId),
    refetchInterval: 10000,
  });

  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduleFrequency, setScheduleFrequency] = useState<ScheduleFrequency>("daily");
  const [scheduleTime, setScheduleTime] = useState("05:00");
  const [scheduleDays, setScheduleDays] = useState<string[]>(["1"]);
  const [scheduleMonthlyDay, setScheduleMonthlyDay] = useState<string>("1");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [concurrency, setConcurrency] = useState(5);
  const [maxPagesInput, setMaxPagesInput] = useState("");
  const [maxArchivesToKeepInput, setMaxArchivesToKeepInput] = useState("");
  const [removeWebflowBadge, setRemoveWebflowBadge] = useState(true);
  const [downloadBlacklistText, setDownloadBlacklistText] = useState("");
  const [hostname, setHostname] = useState("");
  const [hostingAutoPublish, setHostingAutoPublish] = useState(true);
  const [hostingBillingEmail, setHostingBillingEmail] = useState("");
  const [hostingPaymentLinkUrl, setHostingPaymentLinkUrl] = useState("");
  const [hostingBillingStatus, setHostingBillingStatus] = useState<HostingBillingStatus>("not_sent");
  const [hostingSettingsInitialized, setHostingSettingsInitialized] = useState(false);
  const [hostingSettingsDirty, setHostingSettingsDirty] = useState(false);
  const [domainRedirectTargets, setDomainRedirectTargets] = useState<Record<string, string>>({});
  const [domainDnsChecks, setDomainDnsChecks] = useState<Record<string, DomainDnsCheck>>({});
  const [domainMessage, setDomainMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [copiedDnsRecordKey, setCopiedDnsRecordKey] = useState<string | null>(null);

  const site = data?.site;

  useEffect(() => {
    if (!site) {
      return;
    }

    setName(site.name);
    setUrl(site.url);
    setConcurrency(site.concurrency ?? 5);
    setMaxPagesInput(site.maxPages ? String(site.maxPages) : "");
    setMaxArchivesToKeepInput(
      site.maxArchivesToKeep && site.maxArchivesToKeep > 0 ? String(site.maxArchivesToKeep) : ""
    );
    setRemoveWebflowBadge(site.removeWebflowBadge ?? true);
    setDownloadBlacklistText((site.downloadBlacklist ?? []).join("\n"));

    const parsed = parseCron(site.scheduleCron ?? null);
    setScheduleEnabled(site.scheduleEnabled ?? false);
    setScheduleFrequency(parsed.frequency);
    setScheduleTime(parsed.time);
    setScheduleDays(parsed.days);
    setScheduleMonthlyDay(parsed.monthlyDay);
  }, [site]);

  useEffect(() => {
    if (!hostingData?.settings) return;
    if (hostingSettingsInitialized && hostingSettingsDirty) return;
    setHostingAutoPublish(hostingData.settings.hostingAutoPublish);
    setHostingBillingEmail(hostingData.settings.hostingBillingEmail ?? "");
    setHostingPaymentLinkUrl(hostingData.settings.hostingPaymentLinkUrl ?? "");
    setHostingBillingStatus((hostingData.settings.hostingBillingStatus as typeof hostingBillingStatus) || "not_sent");
    setHostingSettingsInitialized(true);
  }, [hostingData?.settings, hostingSettingsInitialized, hostingSettingsDirty]);

  useEffect(() => {
    if (!hostingData?.domains?.length) return;
    setDomainRedirectTargets((prev) => {
      const next = { ...prev };
      for (const domain of hostingData.domains) {
        const currentValue = prev[domain.id];
        if (currentValue === undefined || currentValue === domain.redirectTargetOrigin || currentValue === site?.url) {
          next[domain.id] = domain.redirectTargetOrigin || site?.url || "";
        }
      }
      return next;
    });
  }, [hostingData?.domains, site?.url]);

  const configurationMutation = useMutation({
    mutationFn: (payload: {
      concurrency: number;
      maxPages: number | null;
      maxArchivesToKeep: number | null;
      removeWebflowBadge: boolean;
      downloadBlacklist: string[];
    }) => sitesApi.update(siteId, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      queryClient.invalidateQueries({ queryKey: ["sites", siteId] });
    },
  });

  const startCrawlMutation = useMutation({
    mutationFn: () => sitesApi.startCrawl(siteId),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      queryClient.invalidateQueries({ queryKey: ["sites", siteId] });
      queryClient.invalidateQueries({ queryKey: ["crawls"] });
      navigate({ to: "/crawls/$crawlId", params: { crawlId: data.crawl.id } });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => sitesApi.delete(siteId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      navigate({ to: "/sites" });
    },
  });

  const scheduleMutation = useMutation({
    mutationFn: (payload: { scheduleEnabled: boolean; scheduleCron: string | null }) =>
      sitesApi.update(siteId, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      queryClient.invalidateQueries({ queryKey: ["sites", siteId] });
    },
  });

  const basicInfoMutation = useMutation({
    mutationFn: (payload: { name: string; url: string }) => sitesApi.update(siteId, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      queryClient.invalidateQueries({ queryKey: ["sites", siteId] });
    },
  });

  const publishMutation = useMutation({
    mutationFn: (crawlId?: string) => hostingApi.publish(siteId, { crawlId, activate: true }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["hosting", siteId] });
    },
  });

  const addDomainMutation = useMutation({
    mutationFn: (nextHostname: string) => hostingApi.addDomain(siteId, nextHostname),
    onSuccess: (data) => {
      setHostname("");
      setDomainMessage({
        type: "success",
        text: "alreadyExists" in data && data.alreadyExists ? "Domain already exists; refreshed details." : "Domain added.",
      });
      queryClient.invalidateQueries({ queryKey: ["hosting", siteId] });
    },
    onError: (error) => {
      setDomainMessage({ type: "error", text: error instanceof Error ? error.message : "Failed to add domain" });
    },
  });

  const syncDomainMutation = useMutation({
    mutationFn: (domainId: string) => hostingApi.syncDomain(siteId, domainId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["hosting", siteId] });
    },
  });

  const checkDomainDnsMutation = useMutation({
    mutationFn: (domainId: string) => hostingApi.checkDomainDns(siteId, domainId),
    onSuccess: (data, domainId) => {
      setDomainDnsChecks((prev) => ({ ...prev, [domainId]: data.dns }));
    },
  });

  const deleteDomainMutation = useMutation({
    mutationFn: (domainId: string) => hostingApi.deleteDomain(siteId, domainId),
    onSuccess: () => {
      setDomainMessage({ type: "success", text: "Domain removed." });
      queryClient.invalidateQueries({ queryKey: ["hosting", siteId] });
    },
    onError: (error) => {
      setDomainMessage({ type: "error", text: error instanceof Error ? error.message : "Failed to remove domain" });
      queryClient.invalidateQueries({ queryKey: ["hosting", siteId] });
    },
  });

  const updateDomainMutation = useMutation({
    mutationFn: (payload: { domainId: string; redirectEnabled?: boolean; redirectTargetOrigin?: string | null }) =>
      hostingApi.updateDomain(siteId, payload.domainId, {
        redirectEnabled: payload.redirectEnabled,
        redirectTargetOrigin: payload.redirectTargetOrigin,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["hosting", siteId] });
    },
  });

  const hostingSettingsMutation = useMutation({
    mutationFn: (payload: {
      hostingAutoPublish?: boolean;
      hostingBillingEmail?: string | null;
      hostingPaymentLinkUrl?: string | null;
      hostingBillingStatus?: HostingBillingStatus;
    }) => hostingApi.updateSettings(siteId, payload),
    onSuccess: () => {
      setHostingSettingsDirty(false);
      queryClient.invalidateQueries({ queryKey: ["hosting", siteId] });
      queryClient.invalidateQueries({ queryKey: ["sites", siteId] });
    },
  });

  const activatePublicationMutation = useMutation({
    mutationFn: (publicationId: string) => hostingApi.activatePublication(siteId, publicationId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["hosting", siteId] });
      queryClient.invalidateQueries({ queryKey: ["sites", siteId] });
    },
  });

  const paymentMailto = (() => {
    if (!hostingBillingEmail.trim() || !hostingPaymentLinkUrl.trim()) return null;
    const subject = encodeURIComponent(`Monthly hosted backup for ${site?.name ?? "your site"}`);
    const body = encodeURIComponent(
      `Hi,\n\nYour hosted backup is ready. You can start the monthly hosted backup subscription here:\n\n${hostingPaymentLinkUrl.trim()}\n\nOnce paid, your backup will remain hosted at the configured client subdomain.\n`
    );
    return `mailto:${hostingBillingEmail.trim()}?subject=${subject}&body=${body}`;
  })();

  const copyDnsText = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedDnsRecordKey(key);
    window.setTimeout(() => {
      setCopiedDnsRecordKey((current) => (current === key ? null : current));
    }, 1800);
  };

  if (isLoading) {
    return (
      <div className="p-8 flex items-center justify-center py-20">
        <motion.div
          animate={{ rotate: 360 }}
          transition={{ duration: 1.5, repeat: Infinity, ease: "linear" }}
          className="w-8 h-8 border-2 rounded-full"
          style={{ borderColor: "#27272a", borderTopColor: "#6366f1" }}
        />
      </div>
    );
  }

  if (error || !site) {
    return (
      <div className="p-8">
        <p className="text-sm font-mono" style={{ color: "#ef4444" }}>Failed to load site</p>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto">
      <div className="mb-6 md:mb-8">
        <Link
          to="/sites"
          className="btn-ghost btn-sm mb-4 touch-target-sm inline-flex"
        >
          <ArrowLeft size={14} />
          Back to Sites
        </Link>

        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-3 mb-1">
              <span className="text-xs font-mono" style={{ color: "#6366f1" }}>
                sites/{site.id.slice(0, 8)}
              </span>
            </div>
            <h1 className="text-xl md:text-2xl font-bold truncate" style={{ color: "#fafafa" }}>{site.name}</h1>
            <a
              href={site.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1 mt-1 text-sm font-mono transition-colors hover:opacity-80 truncate"
              style={{ color: "#71717a" }}
            >
              <span className="truncate">{site.url}</span>
              <ExternalLink size={14} className="shrink-0" />
            </a>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <motion.button
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              onClick={() => startCrawlMutation.mutate()}
              disabled={startCrawlMutation.isPending}
              className="btn-primary disabled:opacity-50 touch-target-sm"
            >
              <Play size={16} />
              {startCrawlMutation.isPending ? "Starting..." : "Start Crawl"}
            </motion.button>
            <button
              onClick={() => {
                if (confirm("Are you sure you want to delete this site?")) {
                  deleteMutation.mutate();
                }
              }}
              className="btn-icon-danger touch-target-sm"
              aria-label="Delete site"
            >
              <Trash2 size={16} />
            </button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 md:gap-6">
        {/* Configuration */}
        <div className="lg:col-span-1 space-y-6">
          <div className="card-dark p-6">
            <h2 className="text-sm font-semibold mb-4" style={{ color: "#fafafa" }}>Basic Information</h2>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: "#71717a" }}>Site Name</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="input-dark"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: "#71717a" }}>URL</label>
                <input
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  className="input-dark"
                  required
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  basicInfoMutation.mutate({
                    name: name.trim(),
                    url: url.trim(),
                  });
                }}
                disabled={
                  basicInfoMutation.isPending ||
                  name.trim().length === 0 ||
                  url.trim().length === 0
                }
                className="btn-secondary btn-sm disabled:opacity-50"
              >
                <Save size={14} />
                {basicInfoMutation.isPending ? "Saving..." : "Update Site"}
              </button>
            </div>
          </div>

          <div className="card-dark p-6">
            <h2 className="text-sm font-semibold mb-4" style={{ color: "#fafafa" }}>Configuration</h2>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: "#71717a" }}>Concurrency</label>
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={concurrency}
                  onChange={(e) => setConcurrency(parseInt(e.target.value, 10) || 5)}
                  className="input-dark"
                />
                <p className="text-xs font-mono mt-1" style={{ color: "#52525b" }}>Pages to crawl in parallel</p>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: "#71717a" }}>Max Pages</label>
                <input
                  type="number"
                  min={1}
                  value={maxPagesInput}
                  onChange={(e) => setMaxPagesInput(e.target.value)}
                  className="input-dark"
                  placeholder="Unlimited"
                />
                <p className="text-xs font-mono mt-1" style={{ color: "#52525b" }}>Leave empty for unlimited</p>
              </div>

              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: "#71717a" }}>
                  Max Archives to Keep
                </label>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  value={maxArchivesToKeepInput}
                  onChange={(e) => setMaxArchivesToKeepInput(e.target.value)}
                  className="input-dark"
                  placeholder="Unlimited"
                />
                <p className="text-xs font-mono mt-1" style={{ color: "#52525b" }}>
                  Oldest archives are deleted after this many are kept
                </p>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="removeWebflowBadge"
                  checked={removeWebflowBadge}
                  onChange={(e) => setRemoveWebflowBadge(e.target.checked)}
                  className="rounded"
                  style={{ accentColor: "#6366f1" }}
                />
                <label htmlFor="removeWebflowBadge" className="text-sm" style={{ color: "#a1a1aa" }}>
                  Remove Webflow badge
                </label>
              </div>

              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: "#71717a" }}>Download Blacklist</label>
                <p className="text-xs mb-2" style={{ color: "#52525b" }}>
                  One URL rule per line. Use <code className="code">*</code> at the end for prefix matching.
                </p>
                <textarea
                  value={downloadBlacklistText}
                  onChange={(e) => setDownloadBlacklistText(e.target.value)}
                  className="input-dark min-h-40 font-mono text-xs resize-y"
                  placeholder={"https://cdn.example.com/tracker.js\nhttps://cdn.example.com/embeds/*"}
                />
              </div>

              <button
                type="button"
                onClick={() => {
                  const parsedMaxPages = maxPagesInput.trim() ? parseInt(maxPagesInput.trim(), 10) : null;
                  const parsedMaxArchivesToKeep = maxArchivesToKeepInput.trim()
                    ? parseInt(maxArchivesToKeepInput.trim(), 10)
                    : null;
                  const rules = downloadBlacklistText
                    .split("\n")
                    .map((line) => line.trim())
                    .filter((line) => line.length > 0);
                  configurationMutation.mutate({
                    concurrency: Math.max(1, Math.min(30, concurrency)),
                    maxPages:
                      parsedMaxPages && !Number.isNaN(parsedMaxPages) && parsedMaxPages > 0
                        ? parsedMaxPages
                        : null,
                    maxArchivesToKeep:
                      parsedMaxArchivesToKeep &&
                      !Number.isNaN(parsedMaxArchivesToKeep) &&
                      parsedMaxArchivesToKeep > 0
                        ? parsedMaxArchivesToKeep
                        : null,
                    removeWebflowBadge,
                    downloadBlacklist: rules,
                  });
                }}
                disabled={configurationMutation.isPending || concurrency < 1 || concurrency > 30}
                className="btn-secondary btn-sm disabled:opacity-50"
              >
                <Save size={14} />
                {configurationMutation.isPending ? "Saving..." : "Update Configuration"}
              </button>
            </div>
          </div>

          <div className="card-dark p-6">
            <h2 className="text-sm font-semibold mb-4" style={{ color: "#fafafa" }}>Schedule</h2>
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="scheduleEnabled"
                  checked={scheduleEnabled}
                  onChange={(e) => setScheduleEnabled(e.target.checked)}
                  className="rounded"
                  style={{ accentColor: "#6366f1" }}
                />
                <label htmlFor="scheduleEnabled" className="text-sm" style={{ color: "#a1a1aa" }}>
                  Enable scheduled crawls
                </label>
              </div>

              {scheduleEnabled ? (
                <>
                  <div>
                    <label className="block text-xs font-medium mb-2" style={{ color: "#71717a" }}>Frequency</label>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setScheduleFrequency("daily")}
                        className={scheduleFrequency === "daily" ? "btn-primary btn-sm" : "btn-secondary btn-sm"}
                      >
                        Daily
                      </button>
                      <button
                        type="button"
                        onClick={() => setScheduleFrequency("weekly")}
                        className={scheduleFrequency === "weekly" ? "btn-primary btn-sm" : "btn-secondary btn-sm"}
                      >
                        Weekly
                      </button>
                      <button
                        type="button"
                        onClick={() => setScheduleFrequency("monthly")}
                        className={scheduleFrequency === "monthly" ? "btn-primary btn-sm" : "btn-secondary btn-sm"}
                      >
                        Monthly
                      </button>
                    </div>
                  </div>

                  {scheduleFrequency === "weekly" && (
                    <div>
                      <label className="block text-xs font-medium mb-2" style={{ color: "#71717a" }}>Days</label>
                      <div className="flex flex-wrap gap-1.5">
                        {WEEKDAYS.map((day) => {
                          const isSelected = scheduleDays.includes(day.value);
                          return (
                            <button
                              key={day.value}
                              type="button"
                              onClick={() => {
                                const next = isSelected
                                  ? scheduleDays.filter((d) => d !== day.value)
                                  : [...scheduleDays, day.value];
                                setScheduleDays(next.length > 0 ? next : ["1"]);
                              }}
                              className="px-2.5 py-1 rounded-md text-xs font-medium transition-all"
                              style={{
                                backgroundColor: isSelected ? "#6366f1" : "#18181b",
                                color: isSelected ? "white" : "#a1a1aa",
                                border: `1px solid ${isSelected ? "#6366f1" : "#27272a"}`,
                              }}
                            >
                              {day.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {scheduleFrequency === "monthly" && (
                    <div>
                      <label className="block text-xs font-medium mb-2" style={{ color: "#71717a" }}>Day of Month</label>
                      <select
                        value={scheduleMonthlyDay}
                        onChange={(e) => setScheduleMonthlyDay(e.target.value)}
                        className="input-dark"
                      >
                        {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => (
                          <option key={day} value={String(day)}>
                            {day}
                          </option>
                        ))}
                      </select>
                      <p className="text-xs font-mono mt-1" style={{ color: "#52525b" }}>
                        Day of the month when the crawl will run
                      </p>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-medium mb-1" style={{ color: "#71717a" }}>Time</label>
                    <input
                      type="time"
                      value={scheduleTime}
                      onChange={(e) => setScheduleTime(e.target.value)}
                      className="input-dark"
                    />
                    <p className="text-xs font-mono mt-1" style={{ color: "#52525b" }}>
                      Time in Mountain Time (America/Denver)
                    </p>
                  </div>
                </>
              ) : (
                <p className="text-sm" style={{ color: "#52525b" }}>Scheduling disabled</p>
              )}

              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: "#71717a" }}>Generated Cron</label>
                <div className="input-dark font-mono text-sm" style={{ backgroundColor: "#09090b" }}>
                  {scheduleEnabled
                    ? toCronExpression(scheduleFrequency, scheduleTime, scheduleDays, scheduleMonthlyDay) || "Invalid time"
                    : "\u2014"}
                </div>
              </div>

              {site.nextScheduledAt && (
                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: "#71717a" }}>Next Run</label>
                  <div className="text-sm font-mono" style={{ color: "#a1a1aa" }}>
                    {formatToMountainTime(site.nextScheduledAt)}
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  const scheduleCron = scheduleEnabled
                    ? toCronExpression(scheduleFrequency, scheduleTime, scheduleDays, scheduleMonthlyDay)
                    : null;

                  scheduleMutation.mutate({
                    scheduleEnabled,
                    scheduleCron,
                  });
                }}
                disabled={scheduleMutation.isPending}
                className="btn-secondary btn-sm disabled:opacity-50"
              >
                <Save size={14} />
                {scheduleMutation.isPending ? "Saving..." : "Update Schedule"}
              </button>
            </div>
          </div>

          <div className="card-dark p-6">
            <div className="flex items-center gap-2 mb-4">
              <Globe2 size={16} style={{ color: "#6366f1" }} />
              <h2 className="text-sm font-semibold" style={{ color: "#fafafa" }}>Client Domain Hosting</h2>
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: "#71717a" }}>
                  Client subdomain
                </label>
                <input
                  type="text"
                  value={hostname}
                  onChange={(e) => {
                    setHostname(e.target.value);
                    setDomainMessage(null);
                  }}
                  className="input-dark font-mono text-sm"
                  placeholder="backup.client.com"
                />
                <p className="text-xs mt-1" style={{ color: "#52525b" }}>
                  Client will add a CNAME from this hostname to your hosting target.
                </p>
              </div>

              <button
                type="button"
                onClick={() => addDomainMutation.mutate(hostname.trim())}
                disabled={addDomainMutation.isPending || hostname.trim().length === 0}
                className="btn-secondary btn-sm disabled:opacity-50"
              >
                <Globe2 size={14} />
                {addDomainMutation.isPending ? "Adding..." : "Add Domain"}
              </button>

              {domainMessage && (
                <p
                  className="text-xs font-mono"
                  style={{ color: domainMessage.type === "error" ? "#f87171" : "#4ade80" }}
                >
                  {domainMessage.text}
                </p>
              )}

              {hostingData?.cnameTarget && (
                <div className="rounded-lg p-3" style={{ backgroundColor: "#09090b", border: "1px solid #27272a" }}>
                  <p className="text-xs font-semibold mb-2" style={{ color: "#a1a1aa" }}>Required DNS</p>
                  <div className="text-xs font-mono space-y-1" style={{ color: "#71717a" }}>
                    <div>Type: CNAME</div>
                    <div>Target: {hostingData.cnameTarget}</div>
                  </div>
                </div>
              )}

              {hostingData?.publications.length ? (
                <div className="rounded-lg p-3" style={{ backgroundColor: "#09090b", border: "1px solid #27272a" }}>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <p className="text-xs font-semibold" style={{ color: "#a1a1aa" }}>Published Versions</p>
                    <label className="flex items-center gap-1.5 text-xs" style={{ color: "#71717a" }}>
                      <input
                        type="checkbox"
                        checked={hostingAutoPublish}
                        onChange={(e) => {
                          setHostingAutoPublish(e.target.checked);
                          setHostingSettingsDirty(true);
                          hostingSettingsMutation.mutate({ hostingAutoPublish: e.target.checked });
                        }}
                        style={{ accentColor: "#6366f1" }}
                      />
                      Auto latest
                    </label>
                  </div>
                  <div className="space-y-1.5">
                    {hostingData.publications.slice(0, 8).map((publication) => {
                      const isActive = hostingData.domains.some((domain) => domain.activePublicationId === publication.id);
                      return (
                      <div key={publication.id} className="flex items-center justify-between gap-2 text-xs font-mono">
                        <div className="min-w-0">
                          <span style={{ color: "#71717a" }}>{publication.crawlId.slice(0, 8)}</span>
                          {isActive && <span className="ml-2" style={{ color: "#4ade80" }}>live</span>}
                        </div>
                        <div className="flex items-center gap-2">
                          <span style={{ color: publication.status === "published" ? "#4ade80" : publication.status === "failed" ? "#f87171" : "#fbbf24" }}>
                            {publication.status}
                          </span>
                          {publication.status === "published" && !isActive && (
                            <button
                              type="button"
                              className="btn-ghost btn-sm"
                              disabled={activatePublicationMutation.isPending}
                              onClick={() => activatePublicationMutation.mutate(publication.id)}
                            >
                              Rollback
                            </button>
                          )}
                        </div>
                      </div>
                      );
                    })}
                  </div>
                  {!hostingAutoPublish && (
                    <p className="text-xs mt-2" style={{ color: "#fbbf24" }}>
                      Auto latest is off. Hosted domains stay pinned until you re-enable it.
                    </p>
                  )}
                </div>
              ) : null}

              {hostingData?.domains.map((domain) => {
                const dnsCheck = domainDnsChecks[domain.id];
                const dnsRecords = [
                  {
                    key: "cname",
                    label: "Client CNAME",
                    type: "CNAME",
                    name: domain.hostname,
                    value: domain.cnameTarget,
                    verified: dnsCheck?.cname.verified,
                    found: dnsCheck?.cname.values,
                  },
                  ...(domain.ownershipVerificationName && domain.ownershipVerificationValue
                    ? [
                        {
                          key: "ownership-txt",
                          label: "Cloudflare ownership TXT",
                          type: "TXT",
                          name: domain.ownershipVerificationName,
                          value: domain.ownershipVerificationValue,
                          verified: dnsCheck?.ownershipTxt?.verified,
                          found: dnsCheck?.ownershipTxt?.values,
                        },
                      ]
                    : []),
                  ...(domain.sslValidationTxtName && domain.sslValidationTxtValue
                    ? [
                        {
                          key: "ssl-txt",
                          label: "SSL ACME TXT",
                          type: "TXT",
                          name: domain.sslValidationTxtName,
                          value: domain.sslValidationTxtValue,
                          verified: dnsCheck?.sslTxt?.verified,
                          found: dnsCheck?.sslTxt?.values,
                        },
                      ]
                    : []),
                ];
                const dnsRecordsText = dnsRecords
                  .map((record) => `${record.type}\t${record.name}\t${record.value}`)
                  .join("\n");

                return (
                <div key={domain.id} className="rounded-lg p-3 space-y-3" style={{ backgroundColor: "#09090b", border: "1px solid #27272a" }}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <a
                        href={`https://${domain.hostname}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sm font-mono hover:opacity-80 truncate block"
                        style={{ color: "#fafafa" }}
                      >
                        {domain.hostname}
                      </a>
                      <p className="text-xs font-mono mt-1" style={{ color: "#71717a" }}>
                        {domain.status} {domain.sslStatus ? `/ ssl: ${domain.sslStatus}` : ""}
                      </p>
                      <p className="text-xs font-mono mt-1" style={{ color: domain.redirectEnabled ? "#fbbf24" : "#4ade80" }}>
                        mode: {domain.redirectEnabled ? "301 redirect to main site" : "serve backup"}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2 justify-end">
                      <button
                        type="button"
                        onClick={() => syncDomainMutation.mutate(domain.id)}
                        disabled={syncDomainMutation.isPending}
                        className="btn-secondary btn-sm disabled:opacity-50"
                      >
                        <RefreshCw size={14} />
                        Sync Cloudflare
                      </button>
                      <button
                        type="button"
                        onClick={() => checkDomainDnsMutation.mutate(domain.id)}
                        disabled={checkDomainDnsMutation.isPending}
                        className="btn-secondary btn-sm disabled:opacity-50"
                      >
                        <RefreshCw size={14} />
                        Check DNS
                      </button>
                    </div>
                  </div>

                  <div className="rounded-md p-3 text-xs font-mono space-y-3" style={{ backgroundColor: "#050507", border: "1px solid #27272a", color: "#71717a" }}>
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                      <div>
                        <p className="font-semibold" style={{ color: "#a1a1aa" }}>Client DNS records</p>
                        <p style={{ color: "#52525b" }}>Send these exact records to whoever manages DNS for this hostname.</p>
                      </div>
                      <button
                        type="button"
                        className="btn-ghost btn-sm self-start sm:self-auto"
                        onClick={() => copyDnsText(`${domain.id}:all`, dnsRecordsText)}
                      >
                        <Copy size={13} />
                        {copiedDnsRecordKey === `${domain.id}:all` ? "Copied" : "Copy All"}
                      </button>
                    </div>

                    <div className="space-y-2">
                      {dnsRecords.map((record) => {
                        const recordText = `${record.type}\t${record.name}\t${record.value}`;
                        const recordKey = `${domain.id}:${record.key}`;
                        return (
                          <div
                            key={record.key}
                            className="rounded-md p-3 space-y-2"
                            style={{ backgroundColor: "#09090b", border: "1px solid #27272a" }}
                          >
                            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="px-1.5 py-0.5 rounded" style={{ backgroundColor: "#18181b", color: "#fafafa" }}>
                                    {record.type}
                                  </span>
                                  <span style={{ color: "#a1a1aa" }}>{record.label}</span>
                                  {typeof record.verified === "boolean" && (
                                    <span style={{ color: record.verified ? "#4ade80" : "#fbbf24" }}>
                                      {record.verified ? "verified" : "not visible yet"}
                                    </span>
                                  )}
                                </div>
                                <div className="mt-2 grid gap-1">
                                  <div className="break-all"><span style={{ color: "#52525b" }}>Name:</span> {record.name}</div>
                                  <div className="break-all"><span style={{ color: "#52525b" }}>Value:</span> {record.value}</div>
                                </div>
                              </div>
                              <div className="flex flex-wrap gap-1.5 shrink-0">
                                <button type="button" className="btn-ghost btn-sm" onClick={() => copyDnsText(`${recordKey}:name`, record.name)}>
                                  <Copy size={13} />
                                  {copiedDnsRecordKey === `${recordKey}:name` ? "Copied" : "Name"}
                                </button>
                                <button type="button" className="btn-ghost btn-sm" onClick={() => copyDnsText(`${recordKey}:value`, record.value)}>
                                  <Copy size={13} />
                                  {copiedDnsRecordKey === `${recordKey}:value` ? "Copied" : "Value"}
                                </button>
                                <button type="button" className="btn-ghost btn-sm" onClick={() => copyDnsText(`${recordKey}:record`, recordText)}>
                                  <Copy size={13} />
                                  {copiedDnsRecordKey === `${recordKey}:record` ? "Copied" : "Record"}
                                </button>
                              </div>
                            </div>
                            {record.found && (
                              <div className="break-all" style={{ color: "#52525b" }}>
                                Found: {record.found.length ? record.found.join(", ") : "none"}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {(!domain.ownershipVerificationName || !domain.ownershipVerificationValue) && (
                      <p style={{ color: "#fbbf24" }}>
                        Ownership TXT has not been returned by Cloudflare yet. Click Sync Cloudflare after provisioning.
                      </p>
                    )}
                    {(!domain.sslValidationTxtName || !domain.sslValidationTxtValue) && (
                      <p style={{ color: "#fbbf24" }}>
                        SSL ACME TXT has not been returned by Cloudflare yet. Click Sync Cloudflare after the CNAME is visible.
                      </p>
                    )}
                    {dnsCheck && <div>Last checked: {formatToMountainTime(dnsCheck.checkedAt)}</div>}
                  </div>

                  <div className="space-y-2">
                    <label className="flex items-center gap-2 text-xs" style={{ color: "#a1a1aa" }}>
                      <input
                        type="checkbox"
                        checked={domain.redirectEnabled ?? false}
                        onChange={(e) =>
                          updateDomainMutation.mutate({
                            domainId: domain.id,
                            redirectEnabled: e.target.checked,
                            redirectTargetOrigin: domain.redirectTargetOrigin || site.url,
                          })
                        }
                        style={{ accentColor: "#6366f1" }}
                      />
                      Redirect all backup traffic to main site with 301
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="url"
                        value={domainRedirectTargets[domain.id] ?? (domain.redirectTargetOrigin || site.url)}
                        className="input-dark font-mono text-xs"
                        placeholder="https://client.com"
                        onChange={(e) => {
                          const nextValue = e.target.value;
                          setDomainRedirectTargets((prev) => ({ ...prev, [domain.id]: nextValue }));
                        }}
                        onBlur={() => {
                          const nextValue = (domainRedirectTargets[domain.id] ?? "").trim();
                          if (nextValue && nextValue !== (domain.redirectTargetOrigin || site.url)) {
                            updateDomainMutation.mutate({ domainId: domain.id, redirectTargetOrigin: nextValue });
                          }
                        }}
                      />
                    </div>
                    <p className="text-xs" style={{ color: "#52525b" }}>
                      Redirect preserves the path and query, for example /about?x=1 redirects to the same slug on this origin.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      if (confirm(`Remove hosting domain ${domain.hostname}?`)) {
                        deleteDomainMutation.mutate(domain.id);
                      }
                    }}
                    className="btn-ghost btn-sm"
                  >
                    Remove Domain
                  </button>
                </div>
                );
              })}

              <div className="rounded-lg p-3 space-y-3" style={{ backgroundColor: "#09090b", border: "1px solid #27272a" }}>
                <div className="flex items-center gap-2">
                  <CreditCard size={14} style={{ color: "#6366f1" }} />
                  <p className="text-xs font-semibold" style={{ color: "#a1a1aa" }}>Monthly Billing Link</p>
                </div>
                <select
                  value={hostingBillingStatus}
                  onChange={(e) => {
                    setHostingSettingsDirty(true);
                    setHostingBillingStatus(e.target.value as HostingBillingStatus);
                  }}
                  className="input-dark font-mono text-sm"
                >
                  <option value="not_sent">not_sent</option>
                  <option value="sent">sent</option>
                  <option value="paid">paid</option>
                  <option value="past_due">past_due</option>
                  <option value="cancelled">cancelled</option>
                  <option value="internal">internal</option>
                </select>
                {hostingBillingStatus !== "internal" && (
                  <>
                    <input
                      type="email"
                      value={hostingBillingEmail}
                      onChange={(e) => {
                        setHostingSettingsDirty(true);
                        setHostingBillingEmail(e.target.value);
                      }}
                      className="input-dark font-mono text-sm"
                      placeholder="owner@client.com"
                    />
                    <input
                      type="url"
                      value={hostingPaymentLinkUrl}
                      onChange={(e) => {
                        setHostingSettingsDirty(true);
                        setHostingPaymentLinkUrl(e.target.value);
                      }}
                      className="input-dark font-mono text-sm"
                      placeholder="https://buy.stripe.com/..."
                    />
                  </>
                )}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn-secondary btn-sm disabled:opacity-50"
                    disabled={hostingSettingsMutation.isPending}
                    onClick={() =>
                      hostingSettingsMutation.mutate({
                        hostingBillingEmail: hostingBillingStatus === "internal" ? null : hostingBillingEmail.trim() || null,
                        hostingPaymentLinkUrl: hostingBillingStatus === "internal" ? null : hostingPaymentLinkUrl.trim() || null,
                        hostingBillingStatus,
                      })
                    }
                  >
                    <Save size={14} />
                    Save Billing
                  </button>
                  {paymentMailto && (
                    <a
                      href={paymentMailto}
                      className="btn-secondary btn-sm"
                      onClick={() => {
                        hostingSettingsMutation.mutate({ hostingBillingStatus: "sent" });
                      }}
                    >
                      Send Link
                    </a>
                  )}
                </div>
                <p className="text-xs" style={{ color: "#52525b" }}>
                  Set status to internal for DXD-owned backups that should stay hosted without payment details.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Crawl History */}
        <div className="lg:col-span-2">
          <div className="card-dark p-6">
            <h2 className="text-sm font-semibold mb-4" style={{ color: "#fafafa" }}>Crawl History</h2>

            {site.crawls.length === 0 ? (
              <div
                className="text-center py-8 rounded-lg"
                style={{ backgroundColor: "#09090b", border: "1px dashed #27272a" }}
              >
                <p className="text-xs font-mono" style={{ color: "#71717a" }}>No crawls yet</p>
              </div>
            ) : (
              <div className="space-y-2">
                {site.crawls.map((crawl) => (
                  <Link
                    key={crawl.id}
                    to="/crawls/$crawlId"
                    params={{ crawlId: crawl.id }}
                    className="flex items-center justify-between p-4 rounded-lg transition-colors"
                    style={{ backgroundColor: "#09090b", border: "1px solid #27272a" }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.backgroundColor = "#18181b";
                      e.currentTarget.style.borderColor = "#3f3f46";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.backgroundColor = "#09090b";
                      e.currentTarget.style.borderColor = "#27272a";
                    }}
                  >
                    <div>
                      <div className="flex items-center gap-3">
                        <StatusBadge status={crawl.status || "unknown"} />
                        <span className="text-xs font-mono" style={{ color: "#71717a" }}>
                          {formatToMountainTime(crawl.createdAt)}
                        </span>
                      </div>
                      <p className="text-sm mt-1.5 font-mono" style={{ color: "#a1a1aa" }}>
                        {crawl.succeededPages ?? 0} / {crawl.totalPages ?? "?"} pages
                        {crawl.failedPages ? ` (${crawl.failedPages} failed)` : ""}
                      </p>
                    </div>
                    {crawl.status === "completed" &&
                      crawl.outputPath?.endsWith(".zip") &&
                      (crawl.outputSizeBytes ?? 0) > 0 && (
                      <div className="flex items-center gap-2">
                        <a
                          href={crawlsApi.getDownloadUrl(crawl.id)}
                          className="btn-secondary btn-sm"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Download size={14} />
                          Download
                        </a>
                        <button
                          type="button"
                          className="btn-secondary btn-sm disabled:opacity-50"
                          disabled={publishMutation.isPending}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            publishMutation.mutate(crawl.id);
                          }}
                        >
                          <UploadCloud size={14} />
                          {publishMutation.isPending ? "Publishing..." : "Publish"}
                        </button>
                      </div>
                    )}
                  </Link>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, { bg: string; color: string }> = {
    pending: { bg: "rgba(245, 158, 11, 0.15)", color: "#fbbf24" },
    running: { bg: "rgba(59, 130, 246, 0.15)", color: "#60a5fa" },
    completed: { bg: "rgba(34, 197, 94, 0.15)", color: "#4ade80" },
    failed: { bg: "rgba(239, 68, 68, 0.15)", color: "#f87171" },
    cancelled: { bg: "rgba(113, 113, 122, 0.15)", color: "#a1a1aa" },
  };

  const style = styles[status] || styles.pending;

  return (
    <span
      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-mono"
      style={{ backgroundColor: style.bg, color: style.color }}
    >
      <span
        className={`w-1 h-1 rounded-full ${status === "running" ? "animate-pulse" : ""}`}
        style={{
          backgroundColor: style.color,
          boxShadow: status === "running" ? `0 0 6px ${style.color}` : undefined,
        }}
      />
      {status}
    </span>
  );
}
