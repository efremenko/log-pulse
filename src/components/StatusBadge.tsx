import {
  Ban,
  CircleAlert,
  CircleCheck,
  CircleX,
  Clock,
  Eye,
  FilePenLine,
  LoaderCircle,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import {
  EVENT_STATUS_LABELS,
  RECIPIENT_STATUS_LABELS,
  STREAM_STATUS_LABELS,
  type EventStatus,
  type RecipientStatus,
  type StreamStatus,
} from '@/domain/catalogs';

type Tone = 'success' | 'info' | 'warning' | 'danger' | 'neutral';

interface Descriptor {
  label: string;
  tone: Tone;
  Icon: LucideIcon;
  spin?: boolean;
}

const EVENT: Record<EventStatus, Descriptor> = {
  draft: { label: EVENT_STATUS_LABELS.draft, tone: 'neutral', Icon: FilePenLine },
  generating: { label: EVENT_STATUS_LABELS.generating, tone: 'info', Icon: LoaderCircle, spin: true },
  on_review: { label: EVENT_STATUS_LABELS.on_review, tone: 'info', Icon: Eye },
  blocked: { label: EVENT_STATUS_LABELS.blocked, tone: 'danger', Icon: Ban },
  error: { label: EVENT_STATUS_LABELS.error, tone: 'danger', Icon: CircleAlert },
  confirmed: { label: EVENT_STATUS_LABELS.confirmed, tone: 'success', Icon: CircleCheck },
  cancelled: { label: EVENT_STATUS_LABELS.cancelled, tone: 'neutral', Icon: CircleX },
};

const STREAM: Record<StreamStatus, Descriptor> = {
  pending: { label: STREAM_STATUS_LABELS.pending, tone: 'neutral', Icon: Clock },
  generating: { label: STREAM_STATUS_LABELS.generating, tone: 'info', Icon: LoaderCircle, spin: true },
  draft: { label: STREAM_STATUS_LABELS.draft, tone: 'neutral', Icon: FilePenLine },
  blocked: { label: STREAM_STATUS_LABELS.blocked, tone: 'danger', Icon: Ban },
  confirmed: { label: STREAM_STATUS_LABELS.confirmed, tone: 'success', Icon: CircleCheck },
  error: { label: STREAM_STATUS_LABELS.error, tone: 'danger', Icon: CircleAlert },
};

const RECIPIENT: Record<RecipientStatus, Descriptor> = {
  OK: { label: RECIPIENT_STATUS_LABELS.OK, tone: 'success', Icon: CircleCheck },
  WARNING: { label: RECIPIENT_STATUS_LABELS.WARNING, tone: 'warning', Icon: TriangleAlert },
  BLOCKED: { label: RECIPIENT_STATUS_LABELS.BLOCKED, tone: 'danger', Icon: Ban },
};

export function EventStatusBadge({ status }: { status: EventStatus }) {
  return <BadgeView descriptor={EVENT[status]} />;
}

export function StreamStatusBadge({ status }: { status: StreamStatus }) {
  return <BadgeView descriptor={STREAM[status]} />;
}

export function RecipientStatusBadge({ status }: { status: RecipientStatus }) {
  return <BadgeView descriptor={RECIPIENT[status]} />;
}

function BadgeView({ descriptor }: { descriptor: Descriptor }) {
  const { Icon, label, tone, spin } = descriptor;
  return (
    <span className={`badge badge--${tone}`}>
      <Icon size={14} aria-hidden="true" className={spin ? 'badge__spin' : undefined} />
      {label}
    </span>
  );
}
