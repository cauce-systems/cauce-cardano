import {
  ArrowRightIcon as ArrowRight,
  ArrowSquareOutIcon as ArrowSquareOut,
  ArrowLineDownIcon as ArrowLineDown,
  ArrowLineUpIcon as ArrowLineUp,
  BankIcon as Bank,
  CaretDownIcon as CaretDown,
  CaretUpIcon as CaretUp,
  CheckIcon as Check,
  CheckCircleIcon as CheckCircle,
  CopyIcon as Copy,
  GaugeIcon as Gauge,
  GlobeIcon as Globe,
  InfoIcon as Info,
  PlugsIcon as Plugs,
  ReceiptIcon as Receipt,
  ShieldCheckIcon as ShieldCheck,
  SquaresFourIcon as SquaresFour,
  TargetIcon as Target,
  TrophyIcon as Trophy,
  UsersThreeIcon as UsersThree,
  WalletIcon as Wallet,
  WarningCircleIcon as WarningCircle,
  WarningIcon as Warning,
  WrenchIcon as Wrench,
  XIcon as X,
  type Icon as Phosphor,
  type IconWeight,
} from '@phosphor-icons/react'

// System icons come from Phosphor, one import each, wrapped with domain names.
// The rest of the code imports DepositIcon, not ArrowLineDown, so swapping an
// icon is a one-line change. Without `size`, the caller sets the size in CSS.
function icon(I: Phosphor, base?: number, weight: IconWeight = 'regular') {
  const Icon = ({ size = base, className }: { size?: number; className?: string }) => (
    <I size={size} weight={weight} className={className} aria-hidden="true" focusable="false" />
  )
  return Icon
}

export const DashboardIcon = icon(SquaresFour)
export const PoolIcon = icon(Bank)
export const ProvidersIcon = icon(Plugs)
export const PointsIcon = icon(Trophy)
export const NetworkIcon = icon(UsersThree)
export const BountyIcon = icon(Target, 24)
export const WalletIcon = icon(Wallet)
export const DepositIcon = icon(ArrowLineDown, 18)
export const RedeemIcon = icon(ArrowLineUp, 18)
export const CopyIcon = icon(Copy, 18)
export const CheckIcon = icon(Check, 18, 'bold')
export const SortIcon = icon(CaretUp, 14, 'bold')
export const CloseIcon = icon(X, 18)
export const InfoIcon = icon(Info, 20)
export const SuccessIcon = icon(CheckCircle, 20)
export const WarningIcon = icon(Warning, 20)
export const ErrorIcon = icon(WarningCircle, 20)
export const NextIcon = icon(ArrowRight, 18, 'bold')
export const ExpandIcon = icon(CaretDown, 18, 'bold')
export const ExternalIcon = icon(ArrowSquareOut, 16)
export const LimitIcon = icon(Gauge, 24)
export const EscrowIcon = icon(ShieldCheck, 24)
export const TabIcon = icon(Receipt, 24)
export const ReachIcon = icon(Globe, 24)
export const ToolsIcon = icon(Wrench, 24)
