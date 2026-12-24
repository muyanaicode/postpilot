import {
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowUp, GripVertical, X } from "lucide-react";

export interface SortableMediaItem {
  url: string;
  name: string;
  size?: number;
}

function SortableRow({
  item,
  index,
  total,
  dragLabel,
  moveUpLabel,
  moveDownLabel,
  removeLabel,
  onMoveUp,
  onMoveDown,
  onRemove,
}: {
  item: SortableMediaItem;
  index: number;
  total: number;
  dragLabel: string;
  moveUpLabel: string;
  moveDownLabel: string;
  removeLabel: string;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.url });

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      className={`pp-media-item pp-sortable-row ${isDragging ? "is-dragging" : ""}`}
      data-sortable-media-id={item.url}>
      <button type="button" className="pp-drag-handle" aria-label={dragLabel} {...attributes} {...listeners}>
        <GripVertical size={15} aria-hidden="true" />
      </button>
      <div className="pp-sortable-meta">
        <span>{item.name}</span>
        <small>{Math.ceil((item.size ?? 0) / 1024)} KB</small>
      </div>
      <div className="pp-sortable-actions">
        <button type="button" aria-label={moveUpLabel} disabled={index === 0} onClick={onMoveUp}>
          <ArrowUp size={14} aria-hidden="true" />
        </button>
        <button type="button" aria-label={moveDownLabel} disabled={index === total - 1} onClick={onMoveDown}>
          <ArrowDown size={14} aria-hidden="true" />
        </button>
        <button type="button" aria-label={removeLabel} onClick={onRemove}>
          <X size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export function SortableMediaList({
  items,
  onReorder,
  onRemove,
  dragLabel,
  moveUpLabel,
  moveDownLabel,
  removeLabel,
}: {
  items: SortableMediaItem[];
  onReorder: (fromUrl: string, toUrl: string) => void;
  onRemove: (url: string) => void;
  dragLabel: (name: string) => string;
  moveUpLabel: (name: string) => string;
  moveDownLabel: (name: string) => string;
  removeLabel: (name: string) => string;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    onReorder(String(active.id), String(over.id));
  };

  if (items.length === 0) return null;

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <SortableContext items={items.map((item) => item.url)} strategy={verticalListSortingStrategy}>
        <div className="pp-sortable-list" data-sortable-media-list>
          {items.map((item, index) => (
            <SortableRow
              key={item.url}
              item={item}
              index={index}
              total={items.length}
              dragLabel={dragLabel(item.name)}
              moveUpLabel={moveUpLabel(item.name)}
              moveDownLabel={moveDownLabel(item.name)}
              removeLabel={removeLabel(item.name)}
              onMoveUp={() => {
                const prev = items[index - 1];
                if (prev) onReorder(item.url, prev.url);
              }}
              onMoveDown={() => {
                const next = items[index + 1];
                if (next) onReorder(item.url, next.url);
              }}
              onRemove={() => onRemove(item.url)}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}
