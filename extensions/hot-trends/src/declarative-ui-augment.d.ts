import '@ztools/declarative-ui';

declare module '@ztools/declarative-ui' {
  interface ListSectionProps {
    id?: string;
    checkable?: boolean;
    checked?: boolean | 'indeterminate';
    onCheckChange?: (checked?: boolean) => void;
    collapsible?: boolean;
    collapsed?: boolean;
    onCollapseChange?: (collapsed: boolean) => void;
    keepWhenEmpty?: boolean;
    headerActions?: Array<{
      id: string;
      title: string;
      label?: string;
      icon?: unknown;
      active?: boolean;
      disabled?: boolean;
      onAction: () => void | Promise<void>;
    }>;
  }

  interface ListProps {
    sectionLayout?: 'list' | 'cards';
    sectionCardVisibleItems?: number;
  }
}
