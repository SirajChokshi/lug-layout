import type { ImportTrackContext } from "@brr/catalog";
import type { ImportedPierCourse, ImportedPierCourses } from "@brr/import";
import type { MeasuredPierCourse } from "@brr/schema/bundle";

function measured({
  colors: _colors,
  embedded: _embedded,
  reference: _reference,
  ...course
}: ImportedPierCourse): MeasuredPierCourse {
  return course;
}

function merged(
  known: ReadonlyArray<MeasuredPierCourse>,
  added: ReadonlyArray<MeasuredPierCourse>,
): ReadonlyArray<MeasuredPierCourse> {
  const seen = new Set(known.map((course) => course.part));
  return [...known, ...added.filter((course) => !seen.has(course.part))];
}

export class LearnedPierRequests {
  private courses: ReadonlyArray<MeasuredPierCourse> = [];
  private caps: ReadonlyArray<MeasuredPierCourse> = [];

  get learned(): number {
    return this.courses.length + this.caps.length;
  }

  learn(learned: ImportedPierCourses | undefined): void {
    if (learned === undefined) return;
    this.courses = merged(this.courses, learned.courses.map(measured));
    this.caps = merged(this.caps, learned.caps.map(measured));
  }

  track(context: ImportTrackContext | null): ImportTrackContext | null {
    const bundled = context?.pierCourses;
    if (context === null || bundled === undefined) return context;
    return {
      ...context,
      pierCourses: {
        courses: merged(bundled.courses, this.courses),
        caps: merged(bundled.caps, this.caps),
      },
    };
  }
}
