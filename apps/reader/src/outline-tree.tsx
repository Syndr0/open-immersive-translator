import { ChevronRight } from 'lucide-react';
import { useI18n } from './i18n';

export interface OutlineEntry {
  id: string;
  label: string;
  title: string;
  depth: number;
  indent?: number;
  selected?: boolean;
  children: OutlineEntry[];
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
  collapsed,
  onToggle,
  onSelect,
}: {
  nodes: readonly OutlineEntry[];
  collapsed: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onSelect: (id: string) => void;
}) {
  const { t } = useI18n();

  const renderNodes = (items: readonly OutlineEntry[], hiddenByAncestor: boolean) => (
    items.map((node) => {
      const hasChildren = node.children.length > 0;
      const isCollapsed = hasChildren && collapsed.has(node.id);
      const childHidden = hiddenByAncestor || isCollapsed;
      const indentClass = node.indent ? ` outline-indent-${Math.min(2, node.indent)}` : '';

      return (
        <li
          key={node.id}
          className={`outline-branch outline-depth-${node.depth}${node.depth === 0 ? ' outline-chapter' : ''}${indentClass}${hasChildren ? ' has-children' : ''}${isCollapsed ? ' is-collapsed' : ''}`}
        >
          <div className={`outline-row${node.selected ? ' selected' : ''}`} data-outline-selected={node.selected ? 'true' : undefined}>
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
            ) : (
              <span className="outline-toggle-spacer" aria-hidden="true" />
            )}
            <button
              type="button"
              className="outline-item"
              tabIndex={hiddenByAncestor ? -1 : undefined}
              aria-current={node.selected ? 'location' : undefined}
              title={node.title}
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
                {renderNodes(node.children, childHidden)}
              </ul>
            </div>
          )}
        </li>
      );
    })
  );

  return <ul className="outline-root">{renderNodes(nodes, false)}</ul>;
}
