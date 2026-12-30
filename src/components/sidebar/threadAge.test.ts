import { expect, it } from 'vitest'
import { threadAge } from './threadAge'

it('changes time color at ten minutes, one hour, one day and one week', () => {
  expect([0, 9, 10, 59, 60, 1439, 1440, 10079, 10080, NaN].map(threadAge))
    .toEqual(['recent', 'recent', 'hour', 'hour', 'day', 'day', 'week', 'week', 'older', 'older'])
})
