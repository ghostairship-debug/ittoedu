import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import type { CourseRecipeIntent } from '../../core/course/courseRecipeEdits'
export { RECIPE_CATALOG, recipeDefaults, recipeSupportsCurrentPage, type RecipeId } from '../../core/course/courseRecipeEdits'
export interface RecipeInput extends Omit<CourseRecipeIntent, 'surfaceId' | 'stateId'> {
  readonly target: CapturedCourseTarget
}
