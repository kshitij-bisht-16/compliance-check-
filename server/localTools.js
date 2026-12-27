// Tools for the local MCP server. check_floor_plan and open_project write files
// or start the viewer, so the hosted /mcp endpoint must not offer them.
const { tools: shared } = require('./mcpTools');
const { checkFloorPlan } = require('./floorPlan');
const { viewerUrl } = require('./localApp');
const projects = require('./projectStore');

const num = (description) => ({ type: 'number', description });

// Projects in an account open on the site; the rest in the viewer on this computer.
const linkFor = async (id) => (projects.accountUrl() || await viewerUrl()) + '/?project=' + id;
// A project is worth keeping even if the page to show it cannot start.
async function withLink(result, id) {
  try { return { ...result, view: await linkFor(id) }; }
  catch (e) { return { ...result, view: null, view_error: 'Saved, but the viewer could not start: ' + e.message }; }
}

const checkFloorPlanTool = {
  name: 'check_floor_plan',
  description: `Check an architectural floor plan or site plan against UDCPR-style bylaws (setbacks, FSI, coverage, height, parking, room sizes), save it as a project, and get a link to its 2D plan, 3D view and draft sheet.

Read the drawing yourself first, then call this with what you read:
- Use metres. Convert feet and inches (1 ft = 0.3048 m).
- Leave out anything the drawing does not show. Never guess a setback, plot size, height or road width. Ask the user for what is missing, or run the check and say which values it still needs.
- A unit or apartment plan shows the building, not the plot. Give footprint_sqm and leave plot out unless a plot boundary is drawn or its size is stated.
- Room outlines (polygon_m) use one shared origin: x runs left to right, y runs from the REAR of the plot (0) towards the ROAD (largest y). If the road or entrance is at the bottom of the sheet, that is the same way up as the drawing. If it is at the top, turn the plan round. Coordinates start at the corner of the plot, or of the building if no plot is shown.
- Neighbouring rooms share the same wall coordinates, with no gaps or overlaps. Include passages, stairs, balconies and parking so the plan has no holes.
- Every floor uses the same origin, with level 0 for the ground floor.
- If the drawing shows doors and windows, send them all as openings, so the plan and 3D view match it. Without them the app makes up a plausible set.
- For several flats on a floor, start each room label with its flat, such as "Flat 2 Kitchen". Label open ground as drawn (backyard, garden), and leave it and open parking out of footprint_sqm.

Afterwards, look at "recheck" in the result: compare those points with the drawing, and send corrections with project_id. Tell the user the outcome, what is missing, and give them the "view" link. The rule figures are illustrative, so say they must be verified before any submission.`,
  inputSchema: {
    type: 'object',
    properties: {
      project_id: { type: 'string', description: 'Only when changing a saved project. Send just the values that change; the rest are kept. A new rooms list replaces the old one.' },
      name: { type: 'string', description: 'Project name. Required for a new project.' },
      building_type: { type: 'string', description: 'For example "Row house G+1" or "2 BHK apartment"' },
      dimensioned: { type: 'boolean', description: 'True only if the drawing shows dimensions, a scale or a scale bar' },
      scale_note: { type: 'string', description: 'Where the sizes came from, for example "Dimension lines in feet, converted"' },
      plot: {
        type: 'object',
        properties: {
          width_m: num('Plot width along the road'), depth_m: num('Plot depth, from road to rear'),
          area_sqm: num('Plot area, only if stated without both width and depth'), road_width_m: num('Width of the road the plot faces')
        }
      },
      setbacks_m: {
        type: 'object', description: 'Open space between the plot boundary and the building. 0 means it is drawn on the boundary.',
        properties: { front: num('Road side'), rear: num('Opposite the road'), side: num('The smaller of the two sides') }
      },
      footprint_sqm: num('Ground floor building area, not the total of all floors'),
      floors: num('Number of floors, counting the ground floor (G+1 is 2)'),
      height_m: num('Building height'),
      units: num('Number of dwelling units'),
      parking_ecs: num('Parking spaces provided, in car spaces'),
      rooms: {
        type: 'array',
        items: {
          type: 'object', required: ['label'],
          properties: {
            label: { type: 'string', description: 'As written on the drawing' },
            level: { type: 'integer', description: '0 for the ground floor, 1 for the first floor' },
            area_sqm: num('Area as labelled. Leave out to calculate it from the outline.'),
            polygon_m: { type: 'array', description: 'Corners in order, as [x, y] in metres', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } }
          }
        }
      },
      openings: {
        type: 'array', description: 'Doors, windows and shopfronts as drawn. A new list replaces the old one.',
        items: {
          type: 'object', required: ['kind', 'at'],
          properties: {
            kind: { type: 'string', enum: ['door', 'window', 'opening', 'shutter'], description: 'opening is a gap with no door; shutter is a shopfront' },
            at: { type: 'array', description: 'Its centre on the wall, as [x, y] in metres', items: { type: 'number' }, minItems: 2, maxItems: 2 },
            width_m: num('Width'), level: { type: 'integer', description: '0 for the ground floor' }
          }
        }
      },
      notes: { type: 'string', description: 'What was unclear or hard to read' },
      drawing_path: { type: 'string', description: 'Full path of the image on this computer, if you know it, so it is kept with the project. Do not make one up for an image attached in chat.' }
    }
  },
  run: async (a) => { const r = await checkFloorPlan(a || {}); return withLink(r, r.project_id); }
};

const openProjectTool = {
  name: 'open_project',
  description: 'Get a link to a saved project: 2D plan, 3D view, compliance checks and draft sheet. Links to localhost work while Claude is running.',
  inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Project id from list_projects' } }, required: ['id'] },
  run: async (a) => {
    const p = await projects.get((a && a.id) || '');
    if (!p) throw new Error('Project not found: ' + (a && a.id));
    return { project_id: p.id, name: p.name, view: await linkFor(p.id) };
  }
};

module.exports = {
  tools: [checkFloorPlanTool, openProjectTool, ...shared],
  instructions: 'Checks architectural floor plans against UDCPR-style bylaws. When the user shares a floor plan or site plan and wants it checked or viewed in 3D, read the drawing and call check_floor_plan. Use check_compliance only for figures without a drawing.'
};
