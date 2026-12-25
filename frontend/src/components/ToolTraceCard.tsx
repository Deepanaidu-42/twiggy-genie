import { useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  Wrench,
  XCircle,
} from "lucide-react";
import type { ToolTraceEntry } from "../types/api";

interface ToolTraceCardProps {
  traces: ToolTraceEntry[];
}

export function ToolTraceCard({ traces }: ToolTraceCardProps) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  if (traces.length === 0) return null;

  const toggle = (callId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(callId)) next.delete(callId);
      else next.add(callId);
      return next;
    });
  };

  return (
    <div
      className="mt-3 space-y-2"
      aria-label="MCP tool execution traces"
      data-testid="tool-trace-list"
    >
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-stone-500">
        <Wrench className="w-3 h-3" aria-hidden="true" />
        Tool Execution ({traces.length})
      </div>
      {traces.map((trace) => {
        const isOpen = expandedIds.has(trace.callId);
        const statusStyles =
          trace.status === "success"
            ? "border-emerald-200 bg-emerald-50/60"
            : trace.status === "error"
              ? "border-rose-200 bg-rose-50/70"
              : "border-amber-200 bg-amber-50/60";

        return (
          <div
            key={trace.callId}
            className={`rounded-xl border text-xs overflow-hidden ${statusStyles}`}
            data-testid={`tool-trace-${trace.name}`}
          >
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => toggle(trace.callId)}
              className="w-full flex items-start justify-between gap-2 px-3 py-2 text-left cursor-pointer hover:bg-black/[0.02]"
            >
              <div className="flex items-start gap-2 min-w-0">
                {trace.status === "running" && (
                  <Loader2
                    className="w-3.5 h-3.5 mt-0.5 text-amber-600 animate-spin shrink-0"
                    aria-hidden="true"
                  />
                )}
                {trace.status === "success" && (
                  <CheckCircle2
                    className="w-3.5 h-3.5 mt-0.5 text-emerald-600 shrink-0"
                    aria-hidden="true"
                  />
                )}
                {trace.status === "error" && (
                  <XCircle
                    className="w-3.5 h-3.5 mt-0.5 text-rose-600 shrink-0"
                    aria-hidden="true"
                  />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <code className="font-mono font-semibold text-stone-900">
                      {trace.name}
                    </code>
                    <span
                      className={`inline-flex rounded-full px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                        trace.status === "success"
                          ? "bg-emerald-100 text-emerald-800"
                          : trace.status === "error"
                            ? "bg-rose-100 text-rose-800"
                            : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {trace.status}
                    </span>
                    {trace.errorCode && (
                      <span className="font-mono text-[10px] text-rose-700">
                        {trace.errorCode}
                      </span>
                    )}
                    {trace.durationMs !== undefined && (
                      <span className="text-[10px] text-stone-500">
                        {trace.durationMs}ms
                      </span>
                    )}
                  </div>
                  {trace.summary && (
                    <p className="mt-0.5 text-stone-700 break-words">
                      {trace.summary}
                    </p>
                  )}
                  <p className="mt-0.5 font-mono text-[11px] text-stone-500 truncate">
                    args: {JSON.stringify(trace.arguments)}
                  </p>
                </div>
              </div>
              {isOpen ? (
                <ChevronDown className="w-3.5 h-3.5 mt-0.5 text-stone-500 shrink-0" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 mt-0.5 text-stone-500 shrink-0" />
              )}
            </button>

            {isOpen && (
              <div className="border-t border-stone-200/70 bg-white/80 px-3 py-2 space-y-2">
                <div>
                  <div className="text-[10px] font-semibold uppercase text-stone-500 mb-0.5">
                    Arguments
                  </div>
                  <pre className="font-mono text-[11px] text-stone-800 overflow-x-auto whitespace-pre-wrap">
                    {JSON.stringify(trace.arguments, null, 2)}
                  </pre>
                </div>
                {trace.errorMessage && (
                  <div className="text-rose-700 font-medium">
                    Error: {trace.errorMessage}
                  </div>
                )}
                {trace.result && (
                  <div>
                    <div className="text-[10px] font-semibold uppercase text-stone-500 mb-0.5">
                      Result
                    </div>
                    <pre className="font-mono text-[11px] text-stone-700 max-h-48 overflow-auto whitespace-pre-wrap">
                      {JSON.stringify(trace.result, null, 2)}
                    </pre>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
