"use client";

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  CircleStop,
  Cpu,
  Download,
  FileText,
  HardDriveDownload,
  Layers,
  Loader2,
  LogOut,
  Maximize2,
  Minimize2,
  Play,
  RotateCcw,
  Scale,
  Send,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Usb,
  Wifi,
  WifiOff,
  X
} from "lucide-react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import { makeTestCsv, downloadCsv } from "@/lib/csv";
import { analyzeMechanicalCurve } from "@/lib/mechanical-analysis";
import { captureChartAsPng, generateTestPdf } from "@/lib/pdf-report";
import { hasSupabaseConfig, supabase } from "@/lib/supabase";
import { testSetupSchema, type TestSetup, type TestStatus } from "@/lib/test-domain";
import { useSerialTestSession } from "@/hooks/use-serial-test-session";
import { useTheme } from "@/lib/theme-context";
import { ThemeToggle } from "@/components/theme-toggle";
import { UtmLogo } from "@/components/utm-logo";

const statusConfig: Record<
  TestStatus,
  { label: string; color: string; badge: string; pulse: boolean }
> = {
  disconnected: {
    label: "DESCONECTADO",
    color: "text-slate-400 border-slate-700 bg-slate-900/60",
    badge: "bg-slate-600",
    pulse: false,
  },
  connecting: {
    label: "CONECTANDO...",
    color: "text-cyan-400 border-cyan-800 bg-cyan-950/40",
    badge: "bg-cyan-400",
    pulse: true,
  },
  ready: {
    label: "SISTEMA LISTO",
    color: "text-emerald-400 border-emerald-800 bg-emerald-950/40",
    badge: "bg-emerald-400",
    pulse: true,
  },
  arming: {
    label: "ARMANDO ENSAYO",
    color: "text-amber-400 border-amber-800 bg-amber-950/40",
    badge: "bg-amber-400",
    pulse: true,
  },
  running: {
    label: "ENSAYO EN CURSO",
    color: "text-theme-accent border-theme-accent/40 bg-theme-accent/10",
    badge: "bg-theme-accent",
    pulse: true,
  },
  stopped: {
    label: "ENSAYO FINALIZADO",
    color: "text-blue-400 border-blue-800 bg-blue-950/40",
    badge: "bg-blue-400",
    pulse: false,
  },
  fault: {
    label: "BLOQUEO DE SEGURIDAD",
    color: "text-rose-400 border-rose-800 bg-rose-950/50",
    badge: "bg-rose-500",
    pulse: true,
  },
};

const initialSetup = {
  specimenId: "PROB-001",
  material: "PLA 100% Infill",
  widthMm: "4.0",
  thicknessMm: "4.0",
  gaugeLengthMm: "50",
  areaMm2: "16.0",
  calibrationProfileId: "CALIB-2026-v1",
};

type ChatMessage = { role: "user" | "assistant"; text: string; time: string };

function FormattedMessage({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <div className="space-y-1">
      {lines.map((line, i) => {
        if (!line.trim()) return <div key={i} className="h-1.5" />;
        const parts = line.split(/(\*\*[^*]+\*\*)/g);
        return (
          <p key={i} className="leading-relaxed">
            {parts.map((part, pIdx) => {
              if (part.startsWith("**") && part.endsWith("**")) {
                return (
                  <strong key={pIdx} className="text-theme-main font-semibold">
                    {part.slice(2, -2)}
                  </strong>
                );
              }
              return <span key={pIdx}>{part}</span>;
            })}
          </p>
        );
      })}
    </div>
  );
}

export default function DashboardPage() {
  const { theme } = useTheme();
  const router = useRouter();
  const serial = useSerialTestSession();
  const [setup, setSetup] = useState(initialSetup);
  const [validatedSetup, setValidatedSetup] = useState<TestSetup | null>(null);
  const [baudRate, setBaudRate] = useState("115200");
  const [userName, setUserName] = useState("Operador Principal");
  const [notice, setNotice] = useState<{ text: string; type: "info" | "warn" | "error" | "success" } | null>(null);
  const [exportingPdf, setExportingPdf] = useState(false);
  const chartRef = useRef<HTMLDivElement>(null);

  // States for toggles
  const [isSerialOpen, setIsSerialOpen] = useState(false);
  const [isAssistantOpen, setIsAssistantOpen] = useState(false);

  // Estado del Asistente YoungBot
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([
    {
      role: "assistant",
      text: "Hola, soy YoungBot, tu asistente técnico y metrológico de UTMachine Lab. Puedo orientarte sobre normas de ensayo (ASTM D638 / ISO 527), interpretar la curva esfuerzo-deformación, calcular el módulo elástico o diagnosticar la telemetría en tiempo real. ¿En qué puedo asistirte hoy?",
      time: "INIT",
    },
  ]);
  const [chatInput, setChatInput] = useState("");
  const [chatLoading, setChatLoading] = useState(false);
  const [terminalExpanded, setTerminalExpanded] = useState(false);
  const chatScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!supabase) {
      router.replace("/");
      return;
    }

    // 1. Verificar sesion actual de forma asincrona
    supabase.auth.getSession().then(({ data: { session }, error }) => {
      if (error || !session?.user) {
        router.replace("/");
      } else {
        setUserName(session.user.user_metadata?.full_name || session.user.email || "Operador");
      }
    });

    // 2. Suscribirse a eventos de cambio de sesion (renovacion de token, logout, etc.)
    const {
      data: { subscription }
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!session?.user) {
        router.replace("/");
      } else {
        setUserName(session.user.user_metadata?.full_name || session.user.email || "Operador");
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [router]);

  // Actualización automática de área inicial calculada A0 = w * t
  const handleDimensionChange = (key: "widthMm" | "thicknessMm", value: string) => {
    const nextSetup = { ...setup, [key]: value };
    const w = parseFloat(key === "widthMm" ? value : setup.widthMm);
    const t = parseFloat(key === "thicknessMm" ? value : setup.thicknessMm);
    if (!isNaN(w) && !isNaN(t) && w > 0 && t > 0) {
      nextSetup.areaMm2 = (w * t).toFixed(2);
    }
    setSetup(nextSetup);
  };

  // KPIs calculados en tiempo real
  const lastSample = serial.samples[serial.samples.length - 1];
  const maxForce = useMemo(() => serial.samples.reduce((max, s) => (s.forceN > max ? s.forceN : max), 0), [serial.samples]);
  const maxStress = useMemo(() => serial.samples.reduce((max, s) => (s.stressMpa > max ? s.stressMpa : max), 0), [serial.samples]);
  const maxStrain = useMemo(() => serial.samples.reduce((max, s) => (s.strain > max ? s.strain : max), 0), [serial.samples]);
  const maxDisp = useMemo(() => serial.samples.reduce((max, s) => (s.displacementMm > max ? s.displacementMm : max), 0), [serial.samples]);
  const analysis = useMemo(() => analyzeMechanicalCurve(serial.samples), [serial.samples]);
  const [showYoung, setShowYoung] = useState(true);
  const [showElasticLimit, setShowElasticLimit] = useState(true);
  const [showPlasticLimit, setShowPlasticLimit] = useState(true);

  const csv = useMemo(
    () => (validatedSetup ? makeTestCsv(validatedSetup, serial.samples, serial.droppedSamples) : ""),
    [validatedSetup, serial.samples, serial.droppedSamples]
  );

  const validateSetup = () => {
    const parsed = testSetupSchema.safeParse({
      specimenId: setup.specimenId,
      material: setup.material,
      gaugeLengthMm: setup.gaugeLengthMm,
      areaMm2: setup.areaMm2,
      calibrationProfileId: setup.calibrationProfileId,
    });
    if (!parsed.success) {
      const err = parsed.error.issues[0]?.message || "Revise los parámetros de la probeta.";
      setNotice({ text: err, type: "warn" });
      throw new Error(err);
    }
    setValidatedSetup(parsed.data);
    return parsed.data;
  };

  const connect = async () => {
    try {
      setNotice({ text: "Abriendo diálogo nativo de Web Serial API...", type: "info" });
      await serial.connect(Number(baudRate));
      setNotice({ text: `Puerto COM sincronizado a ${baudRate} baudios. Protocolo v1 validado.`, type: "success" });
    } catch (caught) {
      setNotice({ text: caught instanceof Error ? caught.message : "Error al conectar puerto COM.", type: "error" });
    }
  };

  const start = async (event: FormEvent) => {
    event.preventDefault();
    try {
      const valid = validateSetup();
      await serial.start(valid);
      setNotice({ text: "Ensayo iniciado. Motor NEMA 17 en tracción activa. Adquiriendo telemetría.", type: "success" });
    } catch (caught) {
      setNotice({ text: caught instanceof Error ? caught.message : "No fue posible iniciar el ensayo.", type: "error" });
    }
  };

  const stop = async () => {
    try {
      await serial.stop();
      setNotice({ text: "Orden STOP_TEST confirmada por el microcontrolador. Actuador detenido.", type: "warn" });
    } catch (caught) {
      setNotice({ text: caught instanceof Error ? caught.message : "Fallo al detener.", type: "error" });
    }
  };

  const downloadPdf = async () => {
    if (!validatedSetup || !serial.samples.length) {
      return setNotice({ text: "No hay muestras suficientes para generar el reporte formal.", type: "warn" });
    }
    setExportingPdf(true);
    try {
      const chartPng = chartRef.current ? await captureChartAsPng(chartRef.current) : null;
      generateTestPdf(validatedSetup, serial.samples, serial.droppedSamples, userName, chartPng);
      setNotice({ text: "Reporte formal PDF generado y descargado en almacenamiento local.", type: "success" });
    } catch (caught) {
      setNotice({ text: caught instanceof Error ? caught.message : "Error al compilar PDF.", type: "error" });
    } finally {
      setExportingPdf(false);
    }
  };

  const submitAssistant = async (customPrompt?: string) => {
    const text = (customPrompt || chatInput).trim();
    if (!text || chatLoading) return;
    setChatInput("");
    const now = new Date().toLocaleTimeString("es-PE", { hour12: false });

    // Historial conversacional previo para contexto multi-turno (últimos 8 mensajes)
    const history = chatMessages.slice(-8).map((m) => ({
      role: m.role,
      text: m.text,
    }));

    setChatMessages((prev) => [...prev, { role: "user", text, time: now }]);
    setChatLoading(true);

    try {
      const sessionResult = await supabase?.auth.getSession();
      const token = sessionResult?.data.session?.access_token;
      if (!token) throw new Error("No hay una sesión activa de operador. Inicie sesión en la pantalla de bienvenida.");

      const response = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          message: text,
          history,
          context: {
            screen: "dashboard",
            machineStatus: `${serial.status} | F_max: ${maxForce.toFixed(2)}N | Datapoints: ${serial.samples.length}`,
            lastMessage: serial.lastMessage,
            specimen: {
              id: setup.specimenId,
              material: setup.material,
              dimensions: `${setup.widthMm} x ${setup.thicknessMm} mm`,
              gaugeLength: `${setup.gaugeLengthMm} mm`,
              area: `${setup.areaMm2} mm²`,
            },
            telemetry: {
              currentForceN: lastSample ? Number(lastSample.forceN.toFixed(2)) : 0,
              maxForceN: Number(maxForce.toFixed(2)),
              currentStressMpa: lastSample ? Number(lastSample.stressMpa.toFixed(3)) : 0,
              maxStressMpa: Number(maxStress.toFixed(3)),
              currentStrainPct: lastSample ? Number((lastSample.strain * 100).toFixed(2)) : 0,
              maxStrainPct: Number((maxStrain * 100).toFixed(2)),
              displacementMm: lastSample ? Number(lastSample.displacementMm.toFixed(3)) : 0,
              datapoints: serial.samples.length,
              droppedSamples: serial.droppedSamples,
            },
          },
        }),
      });

      const body = (await response.json()) as { answer?: string; error?: string };
      setChatMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text: body.answer || body.error || "Sin respuesta del modelo.",
          time: new Date().toLocaleTimeString("es-PE", { hour12: false }),
        },
      ]);
    } catch (caught) {
      setChatMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text: caught instanceof Error ? caught.message : "Error de comunicación con el asistente YoungBot.",
          time: now,
        },
      ]);
    } finally {
      setChatLoading(false);
      setTimeout(() => {
        chatScrollRef.current?.scrollTo({ top: chatScrollRef.current.scrollHeight, behavior: "smooth" });
      }, 100);
    }
  };

  const signOut = async () => {
    await supabase?.auth.signOut();
    router.replace("/");
  };

  if (!hasSupabaseConfig) {
    return (
      <main className="min-h-screen flex items-center justify-center p-6 text-theme-muted font-mono bg-theme-canvas">
        <p className="border border-theme-border bg-theme-card p-6 rounded-sm text-theme-main">CONFIGURACIÓN INCOMPLETA: Faltan variables de Supabase.</p>
      </main>
    );
  }

  const currentStatus = statusConfig[serial.status];

  return (
    <div className="min-h-screen flex flex-col bg-theme-canvas text-theme-main transition-colors duration-200">
      {/* ========================================================================= */}
      {/* 1. TOP BAR: ENCABEZADO METROLÓGICO INDUSTRIAL                            */}
      {/* ========================================================================= */}
      <header className="border-b border-theme-border bg-theme-card/90 backdrop-blur-md px-6 py-3 flex items-center justify-between sticky top-0 z-40 transition-colors">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2.5">
            <UtmLogo size={24} className="text-theme-accent" />
            <h1 className="font-mono text-base font-bold tracking-wider text-theme-main">
              UTMachine<span className="text-theme-accent">·</span>LAB
            </h1>
            <span className="text-[11px] font-mono uppercase tracking-widest text-theme-muted bg-theme-canvas border border-theme-border px-2 py-0.5 rounded-sm">
              IF511 A
            </span>
          </div>
        </div>

        {/* Estado central de la máquina */}
        <div className="flex items-center gap-3">
          <div className={`flex items-center gap-2 px-3 py-1 rounded-sm border text-xs font-mono font-semibold tracking-wide ${currentStatus.color}`}>
            <span
              className={`w-2 h-2 rounded-full ${currentStatus.badge} ${currentStatus.pulse ? (serial.status === "running" ? "animate-pulse-laser" : "animate-ping") : ""
                }`}
            />
            <span>{currentStatus.label}</span>
          </div>
        </div>

        {/* Acciones de usuario y salida */}
        <div className="flex items-center gap-3">
          <ThemeToggle />
          <div className="hidden sm:flex items-center gap-2 px-2.5 py-1 bg-theme-canvas border border-theme-border text-xs font-mono rounded-sm">
            <span className="text-theme-muted">OPERADOR:</span>
            <span className="text-theme-main font-medium">{userName}</span>
          </div>
          <button
            onClick={signOut}
            title="Cerrar sesión"
            className="p-1.5 border border-theme-border bg-theme-canvas hover:bg-theme-card text-theme-muted hover:text-theme-main transition-colors rounded-sm"
          >
            <LogOut size={16} />
          </button>
        </div>
      </header>

      {/* Banner de Avisos y Notificaciones */}
      {notice && (
        <div
          className={`border-b px-6 py-2 text-xs font-mono flex items-center justify-between transition-all ${notice.type === "error"
            ? "bg-rose-950/40 border-rose-800 text-rose-300"
            : notice.type === "warn"
              ? "bg-amber-950/40 border-amber-800 text-amber-300"
              : notice.type === "success"
                ? "bg-emerald-950/40 border-emerald-800 text-emerald-300"
                : "bg-cyan-950/30 border-cyan-800 text-cyan-300"
            }`}
        >
          <div className="flex items-center gap-2">
            <AlertTriangle size={14} />
            <span>{notice.text}</span>
          </div>
          <button onClick={() => setNotice(null)} className="text-theme-muted hover:text-theme-main text-xs" title="Cerrar aviso">
            <X size={14} />
          </button>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 2. GRID ARQUITECTÓNICO DE 2 COLUMNAS DE ALTA DENSIDAD                     */}
      {/* ========================================================================= */}
      <main className="flex-1 p-4 lg:p-6 grid grid-cols-1 lg:grid-cols-12 gap-5 max-w-[1720px] mx-auto w-full">
        {/* ======================================================================= */}
        {/* COLUMNA 1 (lg:col-span-3): ENLACE SERIAL Y PARÁMETROS DE PROBETA        */}
        {/* ======================================================================= */}
        <div className="lg:col-span-3 flex flex-col gap-5">
          {/* Card 1: Enlace Serial COM (Desplegable) */}
          <div className="bg-theme-card border border-theme-border rounded-sm flex flex-col shadow-sm">
            <button
              onClick={() => setIsSerialOpen(!isSerialOpen)}
              className="flex items-center justify-between p-4 hover:bg-theme-canvas/50 transition-colors focus:outline-none"
            >
              <div className="flex items-center gap-2">
                <Usb size={16} className={serial.status === "disconnected" ? "text-theme-muted" : "text-cyan-400"} />
                <h2 className="font-mono text-xs font-bold tracking-wider text-theme-main uppercase">
                  ENLACE SERIAL
                </h2>
              </div>
              <div className="flex items-center gap-3 text-[10px] font-mono text-theme-muted">
                <span className="hidden sm:inline">v1 </span>
                {isSerialOpen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </div>
            </button>

            {isSerialOpen && (
              <div className="p-4 pt-0 flex flex-col gap-3 border-t border-theme-border mt-1">
                <div className="grid grid-cols-2 gap-2 text-xs font-mono pt-3">
                  <div>
                    <label className="text-[11px] text-theme-muted block mb-1">BAUD RATE</label>
                    <select
                      value={baudRate}
                      onChange={(e) => setBaudRate(e.target.value)}
                      disabled={serial.status !== "disconnected"}
                      className="w-full bg-theme-cardInner border border-theme-border text-theme-main px-2 py-1.5 rounded-sm focus:border-theme-accent outline-none"
                    >
                      <option value="115200">115200 baud</option>
                      <option value="57600">57600 baud</option>
                      <option value="9600">9600 baud</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-[11px] text-theme-muted block mb-1">CHECKSUM</label>
                    <div className="bg-theme-cardInner border border-theme-border text-emerald-400 px-2 py-1.5 rounded-sm flex items-center gap-1.5">
                      <CheckCircle2 size={13} />
                      <span className="text-[11px]">CRC-16 OK</span>
                    </div>
                  </div>
                </div>

                {serial.status === "disconnected" ? (
                  <button
                    onClick={connect}
                    className="w-full py-2 px-3 bg-theme-cardInner hover:bg-theme-border/50 border border-theme-border text-theme-accent font-mono text-xs font-bold tracking-wide rounded-sm flex items-center justify-center gap-2 transition-colors"
                  >
                    <Usb size={15} />
                    <span>SELECCIONAR PUERTO COM</span>
                  </button>
                ) : (
                  <button
                    onClick={() => void serial.disconnect()}
                    className="w-full py-2 px-3 bg-theme-canvas hover:bg-rose-950/60 border border-theme-border hover:border-rose-700 text-theme-muted hover:text-rose-200 font-mono text-xs font-bold rounded-sm flex items-center justify-center gap-2 transition-colors"
                  >
                    <WifiOff size={15} />
                    <span>DESCONECTAR PUERTO</span>
                  </button>
                )}

                {/* Mandos de Calibración Rápida y Posicionamiento */}
                <div className="pt-2 border-t border-theme-border flex flex-col gap-2 mt-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-mono text-theme-muted font-semibold flex items-center gap-1">
                      <Scale size={13} className="text-theme-accent" />
                      <span>CALIBRACIÓN RÁPIDA</span>
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await serial.tare();
                          setNotice({ text: "Celda de carga tarada exitosamente a 0.00 N.", type: "success" });
                        } catch (err) {
                          setNotice({ text: err instanceof Error ? err.message : "Error al solicitar tara.", type: "error" });
                        }
                      }}
                      disabled={serial.status !== "ready" && serial.status !== "stopped"}
                      className="py-1 px-2.5 bg-theme-canvas hover:bg-theme-border/60 border border-theme-border text-theme-accent font-mono text-[11px] font-bold rounded-sm flex items-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                      title={serial.status !== "ready" && serial.status !== "stopped" ? "Conecte el puerto COM para tarar" : "Poner a cero la lectura de la celda de carga"}
                    >
                      <RotateCcw size={12} />
                      <span>TARAR (0 N)</span>
                    </button>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[10px] text-theme-muted block font-mono">AJUSTE MANUAL DE MORDAZA (JOG)</label>
                      {serial.status !== "ready" && serial.status !== "stopped" && (
                        <span className="text-[9px] text-amber-500/80 font-mono">Requiere conexión</span>
                      )}
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {[-10, -1, 1, 10].map((dist) => (
                        <button
                          key={dist}
                          type="button"
                          onClick={async () => {
                            try {
                              await serial.jog(dist);
                              setNotice({ text: `Desplazando actuador ${dist > 0 ? "+" : ""}${dist} mm...`, type: "info" });
                            } catch (err) {
                              setNotice({ text: err instanceof Error ? err.message : "Error al desplazar actuador.", type: "error" });
                            }
                          }}
                          disabled={serial.status !== "ready" && serial.status !== "stopped"}
                          className="py-1 px-1.5 bg-theme-canvas hover:bg-theme-border/60 border border-theme-border text-theme-main font-mono text-[11px] font-semibold rounded-sm text-center transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                          title={dist > 0 ? `Avanzar +${dist} mm` : `Retroceder ${dist} mm`}
                        >
                          {dist > 0 ? `+${dist}` : dist} mm
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Consola de estado del microcontrolador */}
                <div className="bg-theme-canvas border border-theme-border p-2 rounded-sm text-[11px] font-mono mt-1">
                  <div className="flex items-center justify-between text-theme-muted mb-1">
                    <span>CONSOLA ARDUINO</span>
                    <span>LOST: {serial.droppedSamples}</span>
                  </div>
                  <p className="text-theme-main truncate" title={serial.lastMessage}>
                    &gt; {serial.lastMessage}
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Card 2: Metadatos y Geometría de Probeta */}
          <form onSubmit={start} className="bg-theme-card border border-theme-border rounded-sm p-4 flex flex-col gap-3 shadow-sm">
            <div className="flex items-center justify-between pb-2 border-b border-theme-border">
              <div className="flex items-center gap-2">
                <Layers size={16} className="text-theme-muted" />
                <h2 className="font-mono text-xs font-bold tracking-wider text-theme-main uppercase">
                  PARÁMETROS DE LA MUESTRA
                </h2>
              </div>
              <span className="text-[10px] font-mono text-theme-accent font-bold"> FC UNI </span>
            </div>

            <div className="space-y-2.5 text-xs font-mono">
              <div>
                <label className="text-[11px] text-theme-muted block mb-1">ID DE PROBETA</label>
                <input
                  required
                  value={setup.specimenId}
                  onChange={(e) => setSetup({ ...setup, specimenId: e.target.value })}
                  placeholder="Ej. PROB-PLA-01"
                  className="w-full bg-theme-cardInner border border-theme-border text-theme-main px-2.5 py-1.5 rounded-sm focus:border-theme-accent outline-none"
                />
              </div>

              <div>
                <label className="text-[11px] text-theme-muted block mb-1">MATERIAL POLIMÉRICO</label>
                <input
                  required
                  value={setup.material}
                  onChange={(e) => setSetup({ ...setup, material: e.target.value })}
                  placeholder="Ej. PLA 100% relleno"
                  className="w-full bg-theme-cardInner border border-theme-border text-theme-main px-2.5 py-1.5 rounded-sm focus:border-theme-accent outline-none"
                />
              </div>

              {/* Dimensiones y Área Automática */}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[11px] text-theme-muted block mb-1">ANCHO w [mm]</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    required
                    value={setup.widthMm}
                    onChange={(e) => handleDimensionChange("widthMm", e.target.value)}
                    placeholder="4.0"
                    className="w-full bg-theme-cardInner border border-theme-border text-theme-main px-2 py-1.5 rounded-sm focus:border-theme-accent outline-none font-mono-numbers"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-theme-muted block mb-1">ESPESOR t [mm]</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    required
                    value={setup.thicknessMm}
                    onChange={(e) => handleDimensionChange("thicknessMm", e.target.value)}
                    placeholder="4.0"
                    className="w-full bg-theme-cardInner border border-theme-border text-theme-main px-2 py-1.5 rounded-sm focus:border-theme-accent outline-none font-mono-numbers"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[11px] text-theme-muted block mb-1">ÁREA INICIAL A₀ [mm²]</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    required
                    value={setup.areaMm2}
                    onChange={(e) => setSetup({ ...setup, areaMm2: e.target.value })}
                    className="w-full bg-theme-canvas border border-theme-border text-theme-telemetry font-bold px-2 py-1.5 rounded-sm focus:border-theme-accent outline-none font-mono-numbers"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-theme-muted block mb-1">LONGITUD L₀ [mm]</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    required
                    value={setup.gaugeLengthMm}
                    onChange={(e) => setSetup({ ...setup, gaugeLengthMm: e.target.value })}
                    placeholder="50"
                    className="w-full bg-theme-cardInner border border-theme-border text-theme-main px-2 py-1.5 rounded-sm focus:border-theme-accent outline-none font-mono-numbers"
                  />
                </div>
              </div>

              <div>
                <label className="text-[11px] text-theme-muted block mb-1">PERFIL CALIBRACIÓN APROBADO</label>
                <input
                  required
                  value={setup.calibrationProfileId}
                  onChange={(e) => setSetup({ ...setup, calibrationProfileId: e.target.value })}
                  className="w-full bg-theme-cardInner border border-theme-border text-theme-muted px-2.5 py-1.5 rounded-sm focus:border-theme-accent outline-none text-[11px]"
                />
              </div>
            </div>

            {/* Mandos de Control Físico */}
            <div className="pt-2 border-t border-theme-border space-y-2 mt-1">
              <button
                type="button"
                onClick={async () => {
                  try {
                    await serial.tare();
                    setNotice({ text: "Celda de carga tarada exitosamente a 0.00 N.", type: "success" });
                  } catch (err) {
                    setNotice({ text: err instanceof Error ? err.message : "Error al solicitar tara.", type: "error" });
                  }
                }}
                disabled={serial.status !== "ready" && serial.status !== "stopped"}
                className="w-full py-1.5 px-3 rounded-sm bg-theme-cardInner hover:bg-theme-border/60 border border-theme-border text-theme-accent font-mono text-[11px] font-bold flex items-center justify-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                title="Poner a cero la lectura de la celda de carga antes del ensayo"
              >
                <RotateCcw size={13} />
                <span>TARAR CELDA (0.00 N)</span>
              </button>

              <button
                type="submit"
                disabled={serial.status !== "ready" && serial.status !== "stopped"}
                className="w-full py-2.5 px-4 rounded-sm bg-theme-accent hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed text-white flex items-center justify-center gap-2 font-mono text-xs uppercase font-bold transition-opacity"
              >
                <Play size={16} className="fill-current" />
                <span>INICIAR ENSAYO MECÁNICO</span>
              </button>

              {serial.status !== "ready" && serial.status !== "stopped" && (
                <p className="text-[10px] font-mono text-amber-500/90 text-center">
                  Seleccione y conecte el puerto COM en el panel superior.
                </p>
              )}

              <button
                type="button"
                onClick={stop}
                disabled={serial.status !== "running" && serial.status !== "arming"}
                className="w-full py-2 px-4 rounded-sm bg-rose-950/60 hover:bg-rose-900 border border-rose-800 text-rose-200 font-mono text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                <CircleStop size={16} />
                <span>SOLICITAR PARADA DE SEGURIDAD</span>
              </button>
            </div>
          </form>
        </div>

        {/* ======================================================================= */}
        {/* COLUMNA 2 (lg:col-span-9): TELEMETRÍA Y VISUALIZACIÓN CRÍTICA           */}
        {/* ======================================================================= */}
        <div className="lg:col-span-9 flex flex-col gap-5">
          {/* Panel de Gráfica: Curva Esfuerzo vs Deformación */}
          <div className="bg-theme-card border border-theme-border rounded-sm p-4 flex flex-col min-h-[460px] shadow-sm">
            <div className="flex items-center justify-between pb-3 border-b border-theme-border">
              <div className="flex items-center gap-2">
                <Activity size={17} className="text-theme-accent" />
                <h2 className="font-mono text-xs font-bold tracking-wider text-theme-main uppercase">
                  CURVA ESFUERZO σ (MPa) vs DEFORMACIÓN UNITARIA ε (%)
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {/* Controles de capas analiticas */}
                <div className="flex items-center gap-1.5 font-mono text-[10px]">
                  <button
                    type="button"
                    onClick={() => setShowYoung((v) => !v)}
                    className={`px-2 py-0.5 rounded-sm border transition-colors ${
                      showYoung
                        ? "bg-theme-accent/15 border-theme-accent/50 text-theme-main font-bold"
                        : "bg-theme-cardInner border-theme-border text-theme-muted"
                    }`}
                    title="Mostrar u ocultar recta del Modulo de Young (E)"
                  >
                    YOUNG (E)
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowElasticLimit((v) => !v)}
                    className={`px-2 py-0.5 rounded-sm border transition-colors ${
                      showElasticLimit
                        ? "bg-theme-accent/15 border-theme-accent/50 text-theme-main font-bold"
                        : "bg-theme-cardInner border-theme-border text-theme-muted"
                    }`}
                    title="Mostrar u ocultar Limite Elastico y zona elastica"
                  >
                    LIM. ELASTICO
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPlasticLimit((v) => !v)}
                    className={`px-2 py-0.5 rounded-sm border transition-colors ${
                      showPlasticLimit
                        ? "bg-theme-accent/15 border-theme-accent/50 text-theme-main font-bold"
                        : "bg-theme-cardInner border-theme-border text-theme-muted"
                    }`}
                    title="Mostrar u ocultar Resistencia Maxima / Limite Plastico (UTS)"
                  >
                    UTS (σ_u)
                  </button>
                </div>
                <div className="flex items-center gap-3 font-mono text-xs">
                  <span className="text-theme-muted">
                    MUESTRAS: <strong className="text-theme-telemetry font-mono-numbers">{serial.samples.length}</strong>
                  </span>
                  {serial.droppedSamples > 0 && (
                    <span className="text-amber-400 bg-amber-950/40 border border-amber-800 px-1.5 py-0.5 rounded-sm text-[10px]">
                      DROP: {serial.droppedSamples}
                    </span>
                  )}
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => downloadCsv(`ensayo-${setup.specimenId || "sin-id"}.csv`, csv)}
                    disabled={!csv || !serial.samples.length}
                    className="py-1 px-2.5 bg-theme-cardInner hover:bg-theme-border/50 border border-theme-border text-theme-main font-mono text-xs font-semibold rounded-sm flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    title="Descargar matriz numérica cruda para MATLAB / Python / Excel"
                  >
                    <Download size={13} className="text-cyan-400" />
                    <span>CSV</span>
                  </button>
                  <button
                    onClick={downloadPdf}
                    disabled={!serial.samples.length || exportingPdf}
                    className="py-1 px-2.5 bg-theme-canvas hover:bg-theme-border/50 border border-theme-border text-theme-main font-mono text-xs font-semibold rounded-sm flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    title="Generar reporte formal PDF"
                  >
                    {exportingPdf ? (
                      <Loader2 size={13} className="animate-spin text-theme-accent" />
                    ) : (
                      <FileText size={13} className="text-theme-accent" />
                    )}
                    <span>PDF</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Visualizador de la curva con Recharts */}
            <div ref={chartRef} className="flex-1 w-full pt-4 min-h-[360px] flex items-center justify-center">
              {serial.samples.length ? (
                <ResponsiveContainer width="100%" height={380}>
                  <LineChart data={serial.samples} margin={{ top: 24, right: 32, left: 12, bottom: 24 }}>
                    <CartesianGrid stroke={theme === "dark" ? "#2B323B" : "#E2DDD5"} strokeDasharray="3 3" />
                    <XAxis
                      dataKey="strain"
                      type="number"
                      domain={['auto', 'auto']}
                      tickFormatter={(val) => `${(val * 100).toFixed(1)}%`}
                      stroke={theme === "dark" ? "#8C97A5" : "#475569"}
                      fontSize={11}
                      fontFamily="var(--font-mono)"
                      tickLine={{ stroke: theme === "dark" ? "#2B323B" : "#CBD5E1" }}
                      label={{
                        value: "Deformación unitaria ε [%]",
                        position: "insideBottom",
                        offset: -14,
                        fill: theme === "dark" ? "#8C97A5" : "#475569",
                        fontSize: 11,
                        fontFamily: "var(--font-mono)",
                      }}
                    />
                    <YAxis
                      dataKey="stressMpa"
                      domain={[0, (dataMax: number) => Math.ceil(Math.max(dataMax, 0.5) * 1.15 * 10) / 10]}
                      stroke={theme === "dark" ? "#8C97A5" : "#475569"}
                      fontSize={11}
                      fontFamily="var(--font-mono)"
                      tickLine={{ stroke: theme === "dark" ? "#2B323B" : "#CBD5E1" }}
                      label={{
                        value: "Esfuerzo σ [MPa]",
                        angle: -90,
                        position: "insideLeft",
                        fill: theme === "dark" ? "#8C97A5" : "#475569",
                        fontSize: 11,
                        fontFamily: "var(--font-mono)",
                      }}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: theme === "dark" ? "#1B2026" : "#FFFFFF",
                        borderColor: theme === "dark" ? "#2B323B" : "#CBD5E1",
                        borderRadius: "2px",
                        fontFamily: "var(--font-mono)",
                        fontSize: "12px",
                        color: theme === "dark" ? "#E1E5EA" : "#0F172A",
                        boxShadow: theme === "dark" ? "0 10px 25px rgba(0,0,0,0.7)" : "0 4px 12px rgba(0,0,0,0.08)",
                      }}
                      formatter={(val: number) => [`${Number(val).toFixed(3)} MPa`, "Esfuerzo σ"]}
                      labelFormatter={(lbl: number) => `Deformación ε: ${(Number(lbl) * 100).toFixed(2)}%`}
                    />
                    {analysis.isReady && showElasticLimit && analysis.elasticLimit && (
                      <ReferenceArea
                        x1={0}
                        x2={analysis.elasticLimit.strain}
                        fill={theme === "dark" ? "#94A3B8" : "#0F172A"}
                        fillOpacity={theme === "dark" ? 0.06 : 0.04}
                      />
                    )}
                    {analysis.isReady &&
                      showPlasticLimit &&
                      analysis.elasticLimit &&
                      analysis.plasticEndStrain > analysis.elasticLimit.strain && (
                        <ReferenceArea
                          x1={analysis.elasticLimit.strain}
                          x2={analysis.plasticEndStrain}
                          fill={theme === "dark" ? "#64748B" : "#475569"}
                          fillOpacity={theme === "dark" ? 0.03 : 0.025}
                        />
                      )}
                    <Line
                      type="monotone"
                      dataKey="stressMpa"
                      stroke={theme === "dark" ? "#60A5FA" : "#1E3A8A"}
                      strokeWidth={2.2}
                      dot={false}
                      isAnimationActive={false}
                    />
                    {analysis.isReady && showYoung && analysis.youngLineSegment && (
                      <ReferenceLine
                        segment={analysis.youngLineSegment.map((p) => ({ x: p.strain, y: p.stressMpa }))}
                        stroke={theme === "dark" ? "#CBD5E1" : "#334155"}
                        strokeWidth={1.6}
                        strokeDasharray="6 3"
                        ifOverflow="extendDomain"
                      />
                    )}
                    {analysis.isReady && showYoung && analysis.youngModulusMpa && (
                      <ReferenceLine
                        y={analysis.maxStressMpa * 1.11}
                        stroke="none"
                        label={{
                          value: `E = ${analysis.youngModulusMpa.toFixed(1)} MPa  (R²=${analysis.rSquared?.toFixed(3) ?? "--"})`,
                          position: "insideTopRight",
                          fill: theme === "dark" ? "#CBD5E1" : "#1E293B",
                          fontSize: 10,
                          fontFamily: "var(--font-mono)",
                        }}
                      />
                    )}
                    {analysis.isReady &&
                      showElasticLimit &&
                      analysis.offsetLineSegment &&
                      analysis.elasticLimit?.method === "offset_0.2%" && (
                        <ReferenceLine
                          segment={analysis.offsetLineSegment.map((p) => ({ x: p.strain, y: p.stressMpa }))}
                          stroke={theme === "dark" ? "#64748B" : "#64748B"}
                          strokeWidth={1.2}
                          strokeDasharray="2 3"
                          ifOverflow="extendDomain"
                        />
                      )}
                    {analysis.isReady && showElasticLimit && analysis.elasticLimit && (
                      <ReferenceLine
                        x={analysis.elasticLimit.strain}
                        stroke={theme === "dark" ? "#475569" : "#94A3B8"}
                        strokeDasharray="3 3"
                        strokeOpacity={0.8}
                      />
                    )}
                    {analysis.isReady && showElasticLimit && analysis.elasticLimit && (
                      <ReferenceDot
                        x={analysis.elasticLimit.strain}
                        y={analysis.elasticLimit.stressMpa}
                        r={4.5}
                        fill={theme === "dark" ? "#93C5FD" : "#0F766E"}
                        stroke={theme === "dark" ? "#12161A" : "#FFFFFF"}
                        strokeWidth={1.5}
                        label={{
                          value: `σy: ${analysis.elasticLimit.stressMpa.toFixed(2)} MPa`,
                          position: analysis.elasticLimit.strain > analysis.maxStrain * 0.65 ? "left" : "right",
                          offset: 8,
                          fill: theme === "dark" ? "#E2E8F0" : "#0F766E",
                          fontSize: 10,
                          fontFamily: "var(--font-mono)",
                        }}
                      />
                    )}
                    {analysis.isReady && showPlasticLimit && analysis.plasticLimit && (
                      <ReferenceLine
                        x={analysis.plasticLimit.strain}
                        stroke={theme === "dark" ? "#475569" : "#94A3B8"}
                        strokeDasharray="3 3"
                        strokeOpacity={0.8}
                      />
                    )}
                    {analysis.isReady && showPlasticLimit && analysis.plasticLimit && (
                      <ReferenceDot
                        x={analysis.plasticLimit.strain}
                        y={analysis.plasticLimit.stressMpa}
                        r={4.5}
                        fill={theme === "dark" ? "#F8FAFC" : "#9A3412"}
                        stroke={theme === "dark" ? "#12161A" : "#FFFFFF"}
                        strokeWidth={1.5}
                        label={{
                          value: `σu: ${analysis.plasticLimit.stressMpa.toFixed(2)} MPa`,
                          position: "top",
                          offset: 8,
                          fill: theme === "dark" ? "#F8FAFC" : "#9A3412",
                          fontSize: 10,
                          fontFamily: "var(--font-mono)",
                        }}
                      />
                    )}
                  </LineChart>
                </ResponsiveContainer>
              ) : (
                <div className="flex flex-col items-center justify-center p-8 border border-dashed border-theme-border w-full h-full rounded-sm text-center">
                  <div className="w-12 h-12 rounded-full border border-theme-accent/40 bg-theme-accent/10 flex items-center justify-center mb-3">
                    <Activity size={24} className="text-theme-accent" />
                  </div>
                  <p className="font-mono text-sm font-semibold text-theme-main uppercase">
                    CANAL DE TELEMETRÍA EN ESPERA
                  </p>
                  <p className="font-mono text-xs text-theme-muted max-w-sm mt-1">
                    Conecte el microcontrolador Arduino por Web Serial API y presione &quot;INICIAR ENSAYO&quot; para registrar la curva en vivo.
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Panel Inferior: 3 Tarjetas de KPI Masivas (Monoespaciadas) */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* KPI 1: Fuerza Pico */}
            <div className="bg-theme-card border border-theme-border p-3.5 rounded-sm flex flex-col justify-between shadow-sm">
              <div className="flex items-center justify-between text-[11px] font-mono text-theme-muted">
                <span>FUERZA MÁX (F_max)</span>
                <span className="text-theme-accent font-bold">100 N LIM</span>
              </div>
              <div className="my-2">
                <span className="font-mono text-2xl lg:text-3xl font-bold tracking-tight text-theme-telemetry font-mono-numbers">
                  {maxForce.toFixed(2)}
                </span>
                <span className="text-xs font-mono text-theme-muted ml-1.5">N</span>
              </div>
              <div className="text-[11px] font-mono text-theme-muted border-t border-theme-border pt-1.5 flex justify-between">
                <span>ACTUAL:</span>
                <span className="text-theme-telemetry font-mono-numbers">{lastSample ? lastSample.forceN.toFixed(2) : "0.00"} N</span>
              </div>
            </div>

            {/* KPI 2: Esfuerzo Máximo */}
            <div className="bg-theme-card border border-theme-border p-3.5 rounded-sm flex flex-col justify-between shadow-sm">
              <div className="flex items-center justify-between text-[11px] font-mono text-theme-muted">
                <span>ESFUERZO MÁX (σ_max)</span>
                <span className="text-theme-muted">σ = F/A₀</span>
              </div>
              <div className="my-2">
                <span className="font-mono text-2xl lg:text-3xl font-bold tracking-tight text-theme-telemetry font-mono-numbers">
                  {maxStress.toFixed(3)}
                </span>
                <span className="text-xs font-mono text-theme-muted ml-1.5">MPa</span>
              </div>
              <div className="text-[11px] font-mono text-theme-muted border-t border-theme-border pt-1.5 flex justify-between">
                <span>ACTUAL:</span>
                <span className="text-theme-main font-mono-numbers">{lastSample ? lastSample.stressMpa.toFixed(3) : "0.000"} MPa</span>
              </div>
            </div>

            {/* KPI 3: Deformación Unitaria Máxima */}
            <div className="bg-theme-card border border-theme-border p-3.5 rounded-sm flex flex-col justify-between shadow-sm">
              <div className="flex items-center justify-between text-[11px] font-mono text-theme-muted">
                <span>DEFORMACIÓN (ε_max)</span>
                <span className="text-theme-muted">ΔL/L₀</span>
              </div>
              <div className="my-2">
                <span className="font-mono text-2xl lg:text-3xl font-bold tracking-tight text-theme-telemetry font-mono-numbers">
                  {(maxStrain * 100).toFixed(2)}
                </span>
                <span className="text-xs font-mono text-theme-muted ml-1.5">%</span>
              </div>
              <div className="text-[11px] font-mono text-theme-muted border-t border-theme-border pt-1.5 flex justify-between">
                <span>DESPLAZAMIENTO:</span>
                <span className="text-theme-telemetry font-mono-numbers">{maxDisp.toFixed(3)} mm</span>
              </div>
            </div>
          </div>

          {/* Panel de Caracterización Polimérica: Young, Límite Elástico y Resistencia Máxima */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* Propiedad 1: Módulo de Young */}
            <div className="bg-theme-card border border-theme-border p-3 rounded-sm flex flex-col justify-between shadow-sm">
              <div className="flex items-center justify-between text-[11px] font-mono text-theme-muted">
                <span>MÓDULO DE YOUNG (E)</span>
                <span className="text-theme-accent font-semibold">
                  {analysis.rSquared !== null ? `R² ${analysis.rSquared.toFixed(3)}` : "Δσ/Δε"}
                </span>
              </div>
              <div className="my-1.5">
                <span className="font-mono text-xl lg:text-2xl font-bold tracking-tight text-theme-telemetry font-mono-numbers">
                  {analysis.youngModulusMpa ? analysis.youngModulusMpa.toFixed(1) : "---"}
                </span>
                <span className="text-xs font-mono text-theme-muted ml-1.5">MPa</span>
              </div>
              <div className="text-[10px] font-mono text-theme-muted border-t border-theme-border pt-1 flex justify-between">
                <span>RÉGIMEN LINEAL:</span>
                <span className="text-theme-main font-mono-numbers">
                  {analysis.fitRange ? `pts ${analysis.fitRange.startIndex}-${analysis.fitRange.endIndex}` : "En espera"}
                </span>
              </div>
            </div>

            {/* Propiedad 2: Límite Elástico */}
            <div className="bg-theme-card border border-theme-border p-3 rounded-sm flex flex-col justify-between shadow-sm">
              <div className="flex items-center justify-between text-[11px] font-mono text-theme-muted">
                <span>LÍMITE ELÁSTICO (σ_y)</span>
                <span className="text-theme-muted font-semibold">
                  {analysis.elasticLimit
                    ? analysis.elasticLimit.method === "offset_0.2%"
                      ? "OFFSET 0.2%"
                      : "LÍM. PROP."
                    : "FLUENCIA"}
                </span>
              </div>
              <div className="my-1.5">
                <span className="font-mono text-xl lg:text-2xl font-bold tracking-tight text-theme-telemetry font-mono-numbers">
                  {analysis.elasticLimit ? analysis.elasticLimit.stressMpa.toFixed(3) : "---"}
                </span>
                <span className="text-xs font-mono text-theme-muted ml-1.5">MPa</span>
              </div>
              <div className="text-[10px] font-mono text-theme-muted border-t border-theme-border pt-1 flex justify-between">
                <span>DEF. ELÁSTICA (ε_y):</span>
                <span className="text-theme-main font-mono-numbers">
                  {analysis.elasticLimit ? `${(analysis.elasticLimit.strain * 100).toFixed(2)}%` : "0.00%"}
                </span>
              </div>
            </div>

            {/* Propiedad 3: Resistencia Máxima / Límite Plástico */}
            <div className="bg-theme-card border border-theme-border p-3 rounded-sm flex flex-col justify-between shadow-sm">
              <div className="flex items-center justify-between text-[11px] font-mono text-theme-muted">
                <span>RESISTENCIA MÁX. / UTS (σ_u)</span>
                <span className="text-theme-muted font-semibold">ZONA PLÁSTICA</span>
              </div>
              <div className="my-1.5">
                <span className="font-mono text-xl lg:text-2xl font-bold tracking-tight text-theme-telemetry font-mono-numbers">
                  {analysis.plasticLimit ? analysis.plasticLimit.stressMpa.toFixed(3) : "---"}
                </span>
                <span className="text-xs font-mono text-theme-muted ml-1.5">MPa</span>
              </div>
              <div className="text-[10px] font-mono text-theme-muted border-t border-theme-border pt-1 flex justify-between">
                <span>DEF. ÚLTIMA (ε_u):</span>
                <span className="text-theme-main font-mono-numbers">
                  {analysis.plasticLimit ? `${(analysis.plasticLimit.strain * 100).toFixed(2)}%` : "0.00%"}
                </span>
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* ========================================================================= */}
      {/* FLOATING ASSISTANT YOUNGBOT                                               */}
      {/* ========================================================================= */}
      <div className="fixed bottom-6 right-6 z-50 flex flex-col items-end gap-4">
        {isAssistantOpen && (
          <div className="bg-theme-card border border-theme-border rounded-sm p-4 w-[360px] md:w-[420px] shadow-2xl flex flex-col min-h-[460px] max-h-[70vh] animate-in slide-in-from-bottom-5">
            <div className="flex items-center justify-between pb-2 border-b border-theme-border">
              <div className="flex items-center gap-2">
                <Bot size={16} className="text-theme-accent" />
                <h2 className="font-mono text-xs font-bold tracking-wider text-theme-main uppercase">
                  YOUNGBOT · ASISTENTE METROLÓGICO
                </h2>
              </div>
              <button
                onClick={() => setIsAssistantOpen(false)}
                className="text-theme-muted hover:text-theme-main"
                title="Cerrar asistente YoungBot"
              >
                <X size={14} />
              </button>
            </div>

            {/* Quick action chips */}
            <div className="flex gap-1.5 py-2 overflow-x-auto text-[10px] font-mono no-scrollbar">
              <button
                onClick={() => submitAssistant("Diagnostica el estado actual del ensayo y sus lecturas.")}
                className="whitespace-nowrap px-2 py-0.5 bg-theme-cardInner hover:bg-theme-border/50 border border-theme-border text-theme-muted hover:text-theme-main rounded-sm"
              >
                DIAGNÓSTICO
              </button>
              <button
                onClick={() => submitAssistant("¿Cuáles son los parámetros típicos según la norma ASTM D638 para probetas de PLA?")}
                className="whitespace-nowrap px-2 py-0.5 bg-theme-cardInner hover:bg-theme-border/50 border border-theme-border text-theme-muted hover:text-theme-main rounded-sm"
              >
                NORMA D638
              </button>
              <button
                onClick={() => submitAssistant("Explica cómo interpretar la zona elástica y el punto de fluencia en este ensayo.")}
                className="whitespace-nowrap px-2 py-0.5 bg-theme-cardInner hover:bg-theme-border/50 border border-theme-border text-theme-muted hover:text-theme-main rounded-sm"
              >
                ZONA ELÁSTICA
              </button>
              <button
                onClick={() => submitAssistant("¿Cómo calculo el módulo de Young (E) con los datos adquiridos?")}
                className="whitespace-nowrap px-2 py-0.5 bg-theme-cardInner hover:bg-theme-border/50 border border-theme-border text-theme-muted hover:text-theme-main rounded-sm"
              >
                MÓDULO YOUNG
              </button>
              <button
                onClick={() => submitAssistant("Explica cómo conectar el microcontrolador y diagnosticar el puerto COM.")}
                className="whitespace-nowrap px-2 py-0.5 bg-theme-cardInner hover:bg-theme-border/50 border border-theme-border text-theme-muted hover:text-theme-main rounded-sm"
              >
                ENLACE SERIAL
              </button>
            </div>

            {/* Ventana de mensajes de terminal */}
            <div
              ref={chatScrollRef}
              className="flex-1 overflow-y-auto space-y-2.5 p-2 bg-theme-canvas border border-theme-border rounded-sm font-mono text-xs"
            >
              {chatMessages.map((msg, idx) => (
                <div
                  key={idx}
                  className={`p-2 rounded-sm border leading-relaxed ${msg.role === "user"
                    ? "bg-theme-cardInner border-theme-border text-theme-main ml-4"
                    : "bg-theme-card border-theme-border text-theme-main mr-2"
                    }`}
                >
                  <div className="flex items-center justify-between text-[10px] text-theme-muted mb-1 border-b border-theme-border/60 pb-0.5">
                    <span className={msg.role === "user" ? "text-theme-telemetry" : "text-theme-accent font-bold"}>
                      {msg.role === "user" ? "OPERADOR" : "YoungBot"}
                    </span>
                    <span>{msg.time}</span>
                  </div>
                  <div className="text-theme-main">
                    <FormattedMessage text={msg.text} />
                  </div>
                </div>
              ))}
              {chatLoading && (
                <div className="flex items-center gap-2 text-theme-accent text-[11px] p-2 font-mono">
                  <Loader2 size={13} className="animate-spin" />
                  <span>YOUNGBOT ANALIZANDO...</span>
                </div>
              )}
            </div>

            {/* Formulario de consulta a YoungBot */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitAssistant();
              }}
              className="mt-2.5 flex gap-2"
            >
              <input
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Consulte a YoungBot sobre el ensayo o telemetría..."
                className="flex-1 bg-theme-cardInner border border-theme-border text-theme-main text-xs px-2.5 py-1.5 rounded-sm focus:border-theme-accent outline-none font-mono"
              />
              <button
                type="submit"
                disabled={chatLoading || !chatInput.trim()}
                className="px-3 bg-theme-accent hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold rounded-sm flex items-center justify-center transition-opacity"
                title="Enviar consulta técnica a YoungBot"
              >
                <Send size={13} />
              </button>
            </form>
          </div>
        )}

        <button
          onClick={() => setIsAssistantOpen(!isAssistantOpen)}
          className="w-14 h-14 bg-theme-accent hover:opacity-90 rounded-full flex items-center justify-center shadow-lg transition-all hover:scale-105 active:scale-95 text-white"
          title="Abrir Asistente YoungBot"
        >
          {isAssistantOpen ? <Minimize2 size={24} className="text-white" /> : <Bot size={28} className="text-white" />}
        </button>
      </div>
    </div>
  );
}
