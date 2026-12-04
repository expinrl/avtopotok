import { describe, expect, it } from 'vitest';
import type { Dispatch, SetStateAction } from 'react';
import { togglePanel } from '../client/pages/Sources';

/**
 * Панели карточек (журнал, настройки) должны жить отдельно по каждой площадке.
 * Раньше состояние было одним `string | null`: открытие журнала у Дрома закрывало его у Авито,
 * то есть нажатие в одной карточке меняло другую.
 */
describe('togglePanel', () => {
  /** Минимальная модель useState: хранит значение и отдаёт его после каждого вызова. */
  function stateOf(initial: Record<string, boolean>) {
    let value = initial;
    const setter: Dispatch<SetStateAction<Record<string, boolean>>> = (next) => {
      value = typeof next === 'function' ? next(value) : next;
    };
    return { setter, read: () => value };
  }

  it('открывает журнал у нескольких площадок одновременно', () => {
    const state = stateOf({});
    togglePanel(state.setter, 'drom');
    togglePanel(state.setter, 'avito');
    expect(state.read()).toEqual({ drom: true, avito: true });
  });

  it('повторное нажатие закрывает только свою площадку', () => {
    const state = stateOf({ drom: true, avito: true });
    togglePanel(state.setter, 'drom');
    expect(state.read()).toEqual({ drom: false, avito: true });
  });

  it('настройки одной карточки не мешают журналу другой', () => {
    const journal = stateOf({});
    const settings = stateOf({});
    togglePanel(journal.setter, 'drom');
    togglePanel(settings.setter, 'avito');
    expect(journal.read()).toEqual({ drom: true });
    expect(settings.read()).toEqual({ avito: true });
  });
});
