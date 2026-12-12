import { ChevronRight } from 'lucide-react';
import { useI18n } from './i18n';

export interface OutlineEntry {
  id: string;
  label: string;
  title: string;
  depth: number;
  children: OutlineEntry[];
}

function containsHeading(nodes: readonly OutlineEntry[], id: string): boolean {
  for (const node of nodes) {
    if (node.id === id || containsHeading(node.children, id)) return true;
  }
  return false;
}

export function collectOutlineIds(nodes: readonly OutlineEntry[]): string[] {
  const ids: string[] = [];
  const walk = (items: readonly OutlineEntry[]) => {
    for (const item of items) {
      ids.push(item.id);
      if (item.children.length) walk(item.children);
    }
  };
  walk(nodes);
  return ids;
}

export function collectCollapsibleIds(nodes: readonly OutlineEntry[]): string[] {
  const ids: string[] = [];
  const walk = (items: readonly OutlineEntry[]) => {
    for (const item of items) {
      if (item.children.length) {
        ids.push(item.id);
        walk(item.children);
      }
    }
  };
  walk(nodes);
  return ids;
}

export function OutlineTree({
  nodes,
  activeHeading,
  collapsed,
  onToggle,
  onSelect,
}: {
  nodes: readonly OutlineEntry[];
  activeHeading: string | null;
  collapsed: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onSelect: (id: string) => void;
}) {
  const { t } = useI18n();
  const rootHasCollapsible = nodes.some((node) => node.children.length > 0);

  const renderNodes = (items: readonly OutlineEntry[], showGutter: boolean, hiddenByAncestor: boolean) => (
    items.map((node) => {
      const hasChildren = node.children.length > 0;
      const isCollapsed = hasChildren && collapsed.has(node.id);
      const isActive = activeHeading === node.id;
      const isActiveAncestor = !isActive && isCollapsed && activeHeading !== null && containsHeading(node.children, activeHeading);
      const childGutter = node.children.some((child) => child.children.length > 0);
      const childHidden = hiddenByAncestor || isCollapsed;

      return (
        <li
          key={node.id}
          className={`outline-branch outline-depth-${node.depth}${node.depth === 0 ? ' outline-chapter' : ''}${hasChildren ? ' has-children' : ''}${isCollapsed ? ' is-collapsed' : ''}`}
        >
          <div className={`outline-row${isActive ? ' active' : ''}${isActiveAncestor ? ' active-ancestor' : ''}`}>
            {hasChildren ? (
              <button
                type="button"
                className="outline-toggle"
                tabIndex={hiddenByAncestor ? -1 : undefined}
                aria-expanded={!isCollapsed}
                aria-controls={`outline-children-${node.id}`}
                aria-label={t(isCollapsed ? 'expandSection' : 'collapseSection', { name: node.label })}
                title={t(isCollapsed ? 'expandSection' : 'collapseSection', { name: node.label })}
                onClick={() => onToggle(node.id)}
              >
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            ) : showGutter ? (
              <span className="outline-toggle-spacer" aria-hidden="true" />
            ) : null}
            <button
              type="button"
              className={`outline-item${isActive ? ' active' : ''}`}
              tabIndex={hiddenByAncestor ? -1 : undefined}
              title={node.title}
              aria-current={isActive ? 'location' : undefined}
              onClick={() => onSelect(node.id)}
            >
              <span>{node.label}</span>
            </button>
          </div>
          {hasChildren && (
            <div
              id={`outline-children-${node.id}`}
              className={`outline-children-wrap${isCollapsed ? ' is-collapsed' : ''}`}
              aria-hidden={childHidden || undefined}
            >
              <ul className="outline-children">
                {renderNodes(node.children, childGutter, childHidden)}
              </ul>
            </div>
          )}
        </li>
      );
    })
  );

  return <ul className="outline-root">{renderNodes(nodes, rootHasCollapsible, false)}</ul>;
}
