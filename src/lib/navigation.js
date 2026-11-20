import { LayoutDashboard, LayoutTemplate, MessageSquareCode, Search, Sparkles, Users, Wrench, } from 'lucide-react';
export const NAV_ITEMS = [
    { labelKey: 'nav.builder', to: '/builder', icon: Wrench, primary: true },
    { labelKey: 'nav.search', to: '/search', icon: Search, primary: true },
    { labelKey: 'nav.smartBuilder', to: '/builder/ai', icon: Sparkles, badge: 'AI' },
    { labelKey: 'nav.advisor', to: '/ai-advisor', icon: MessageSquareCode },
    { labelKey: 'nav.prebuilt', to: '/prebuilt', icon: LayoutTemplate },
    { labelKey: 'nav.community', to: '/community', icon: Users },
    { labelKey: 'nav.dashboard', to: '/dashboard', icon: LayoutDashboard },
];
export const PREBUILT_FILTERS = [
    { id: 'all' },
    { id: 'gaming' },
    { id: 'ai' },
    { id: 'editing' },
    { id: 'programming' },
    { id: 'workstation' },
    { id: 'streaming' },
];
/* -------------------------------------------------------------------------- */
/*  Builder helpers                                                           */
/* -------------------------------------------------------------------------- */
/** Components required for a complete, bootable build. */
export const ESSENTIAL_CATEGORIES = [
    'cpu',
    'motherboard',
    'ram',
    'psu',
    'storage',
    'case',
];
export const BUILD_ORDER = [
    'cpu',
    'motherboard',
    'gpu',
    'ram',
    'storage',
    'psu',
    'case',
    'cooling',
];
