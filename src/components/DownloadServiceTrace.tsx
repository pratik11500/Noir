import { Check, X } from 'lucide-react';
import type { DownloadAttempt } from '../types/music';

interface DownloadServiceTraceProps {
  attempts?: DownloadAttempt[];
}

export function DownloadServiceTrace({ attempts }: DownloadServiceTraceProps) {
  if (!attempts || attempts.length === 0) return null;

  return (
    <div
      data-testid="download-service-trace"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-relaxed text-[#9E9E98]"
    >
      {attempts.map((step, index) => {
        const ok = step.status === 'success';
        return (
          <span key={`${step.service}-${index}`} className="inline-flex items-center gap-1">
            {index > 0 && (
              <span aria-hidden="true" className="text-[#4F4F4A] mr-1">
                →
              </span>
            )}
            {ok ? (
              <Check className="w-3 h-3 text-[#4ADE80] shrink-0" aria-hidden="true" />
            ) : (
              <X className="w-3 h-3 text-[#F87171] shrink-0" aria-hidden="true" />
            )}
            <span className={ok ? 'text-[#E6E4DE] font-medium' : 'text-[#A8A8A2]'}>
              {step.service}
            </span>
            <span className={ok ? 'text-[#4ADE80]' : 'text-[#F87171]'}>
              ({ok ? step.detail : `Failed: ${step.detail}`})
            </span>
          </span>
        );
      })}
    </div>
  );
}
