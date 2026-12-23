import { describe, expect, it } from 'vitest'
import { pageList } from './pages'

describe('pageList', () => {
  it.each([
    [1, 1, [1]],
    [2, 5, [1, 2, 3, 4, 5]],
    [1, 7, [1, 2, 3, 4, 5, 6, 7]],
    [1, 20, [1, 2, 3, 4, 5, null, 20]],
    [10, 20, [1, null, 9, 10, 11, null, 20]],
    [18, 20, [1, null, 16, 17, 18, 19, 20]]
  ])('page %i of %i', (page, pages, want) => expect(pageList(page, pages)).toEqual(want))
})
