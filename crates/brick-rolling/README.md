# brick-rolling

Swept clearance envelopes: the space a rail vehicle needs as it runs along a track centreline, read from the vehicle's own geometry, and exact questions about what stands in it.

## The vehicle
A `Section` is one vehicle, made of rigid bodies in its own frame (x along the vehicle, y up from the rail top, z across it). Each rigid is a list of `LocalBox`es, one per part.

- A **bogie** rides on two axles that both lie on the centreline, exactly its axle spacing apart. Its pivot sits at a fixed offset from the axles' midpoint, and its own parts are placed from that pivot.
- The **body** rides on two guides exactly the guide span apart: a bogie's pivot, or a fixed axle on the centreline.

That is the same running gear the app's train simulation poses vehicles with, so the envelope is the space the simulated train sweeps.

## The centreline
A `Guideway` is a directed graph of edges, each a run of `Element`s: straight lines between two points, and circular arcs given by their start point, start heading and end point. A track plugin builds it from exact track poses; any track model can implement the trait.

A `Run` is one path through the guideway long enough to hold the vehicle with its rearmost axle anywhere on the run's first edge. Every position a vehicle can stand at on reachable track is covered by some run.

## Exactness
Every quantity is a `Real`, a closed interval of doubles rounded outward, which stays a single exact value whenever the arithmetic is exact. Each answer is proved:

- **Clear** means no position of the vehicle on the run brings any of its part boxes into the interior of the obstacle box.
- **Conflict** means a position exists where a part box certainly overlaps the obstacle's interior, and the witness names it.
- **Unsure** means neither could be proved within the work budget, typically because a part only touches the obstacle at an irrational point. It is never reported as clear.

Boxes that only touch are clear, as they are for placement.

Positions are found by bracketing: a guide a chord ahead is located with doubles, then certified by an interval whose ends straddle the root with certain signs. A run is swept only while the vehicle's axles span less than four thirds of the run's smallest radius (`Sweep::steerable`). Along a centreline whose curvature is at most 1/R, a chord shorter than √2·R turns the tangent by less than a right angle, so the distance to a point ahead grows along the run: each bracket holds the only root, and every guide moves forward with the rearmost axle. Enclosures over a stretch of the run come from those monotone brackets, and the run is split until each obstacle is proved clear or in conflict.

Splitting stops helping once a stretch is shorter than the brackets around its guides, so such a stretch is set aside until everything else is settled: the vehicle usually hits the obstacle for certain just past it. Each half looks only at the parts its whole stretch could not decide, and at their stud columns where they have them, and a part that surely reaches the obstacle but can never be proved to overlap it, such as one within the lean of a car on a slope, settles as unsure at once.

## After a track change
An answer depends only on the runs and vehicles whose reach meets the obstacle's box. A new `Envelope` can `take_over` the one before it: `settle` compares, for each remembered question, the runs and vehicles that come near it now with those that did when it was answered, a few at a time, and names the answers that stand. An answer refined by stud columns is remembered over the reach of both checks. Any difference, in number, order or shape, a vehicle's stud columns included, means the question is asked again, and so does a conflict, because its witness names an edge. When changes follow each other faster than that, the envelopes in between are dropped and the last one is compared with the one that holds the answers. The outline is taken over too: routes whose runs are the same keep it, and the others are swept again.

## Running trains
`motion::Railway` runs the trains: it accelerates, brakes, reverses and derails them along the track, and `gear::Poser` poses each vehicle's running gear. Each tick, `play_clearance::PlayClearance` sweeps the train's parts through the distance it travels, so a thin part between two ticks still stops it, and bisects to the last clear pose before it stops.
