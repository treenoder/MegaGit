// The curriculum: chapters and lessons in the order a developer needs them.
// Every lesson builds its own sandbox, so lessons can be taken in a row or picked by topic.
import { t } from '../../i18n';
import { Chapter, Lesson } from '../lesson';
import { basics } from './basics';
import { branches } from './branches';
import { history, multi } from './history';
import { team } from './team';
import { undo } from './undo';

export function chapters(): Chapter[] {
  return [
    { id: 'start', title: t('First steps') },
    { id: 'undo', title: t('Undoing mistakes') },
    { id: 'branches', title: t('Branches') },
    { id: 'team', title: t('Working with a server') },
    { id: 'history', title: t('Fixing history') },
    { id: 'multi', title: t('Several repositories') },
  ];
}

export function lessons(): Lesson[] {
  return [...basics(), ...undo(), ...branches(), ...team(), ...history(), ...multi()];
}

export function findLesson(id: string): Lesson | undefined {
  return lessons().find(l => l.id === id);
}
