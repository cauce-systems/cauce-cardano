import type { ComponentType, SVGProps } from 'react'
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  Copy,
  Info,
  LayoutDashboard,
  Landmark,
  Trophy,
  Plug,
  TriangleAlert,
  Wallet,
  X,
} from 'lucide-react'

// System icons come from Lucide, one import each, wrapped with domain names and
// the house stroke (1.75). The rest of the code imports DepositIcon, not
// ArrowDownToLine, so swapping an icon is a one-line change. Without `size`,
// the caller sets the size in CSS.
type Lucide = ComponentType<SVGProps<SVGSVGElement> & { size?: number | string; strokeWidth?: number | string }>

function icon(I: Lucide, base?: number, baseStroke = 1.75) {
  const Icon = ({ size = base, stroke = baseStroke, className }: { size?: number; stroke?: number; className?: string }) => (
    <I width={size} height={size} strokeWidth={stroke} className={className} aria-hidden="true" focusable="false" />
  )
  return Icon
}

export const DashboardIcon = icon(LayoutDashboard)
export const PoolIcon = icon(Landmark)
export const ProvidersIcon = icon(Plug)
export const PointsIcon = icon(Trophy)
export const WalletIcon = icon(Wallet)
export const DepositIcon = icon(ArrowDownToLine, 18)
export const RedeemIcon = icon(ArrowUpFromLine, 18)
export const CopyIcon = icon(Copy, 18)
export const CheckIcon = icon(Check, 18, 2.25)
export const SortIcon = icon(ChevronUp, 14, 2)
export const CloseIcon = icon(X, 18)
export const InfoIcon = icon(Info, 20)
export const SuccessIcon = icon(CircleCheck, 20)
export const WarningIcon = icon(TriangleAlert, 20)
export const ErrorIcon = icon(CircleAlert, 20)
