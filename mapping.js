// The one file you edit to describe your own base.
//
// Each entry says: this Airtable table becomes this Postgres table, these
// fields become these columns, and these linked-record fields become foreign
// keys or join tables. The loader and the validator both read it, so the
// checks always match what was loaded.
//
// Column types: text, number, date, boolean, tags (multiple select -> text[])
// and enum (single select -> Postgres enum, with a label -> value map).
// "default" is what a blank cell becomes; without it a blank becomes null.

export const tables = [
  {
    airtable: 'Clients',
    table: 'clients',
    columns: {
      name: { field: 'Name', type: 'text' },
      email: { field: 'Email', type: 'text' },
      website: { field: 'Website', type: 'text' },
      status: {
        field: 'Status',
        type: 'enum',
        values: { Active: 'active', Paused: 'paused', Former: 'former' },
        default: 'active', // used when the cell is blank
      },
    },
    // Rollups and formulas are not loaded. They are recomputed in SQL views,
    // and the validator compares the view against what Airtable shows.
    computed: [{ field: 'Project Count', view: 'client_summary', column: 'project_count' }],
  },
  {
    airtable: 'People',
    table: 'people',
    columns: {
      name: { field: 'Name', type: 'text' },
      email: { field: 'Email', type: 'text' },
      role: { field: 'Role', type: 'text' },
    },
  },
  {
    airtable: 'Projects',
    table: 'projects',
    columns: {
      name: { field: 'Name', type: 'text' },
      status: {
        field: 'Status',
        type: 'enum',
        values: { Planned: 'planned', 'In progress': 'in_progress', Done: 'done' },
        default: 'planned', // used when the cell is blank
      },
      start_date: { field: 'Start Date', type: 'date' },
      budget_hours: { field: 'Budget Hours', type: 'number' },
      tags: { field: 'Tags', type: 'tags' },
    },
    // Linked record, one to many: a foreign key column on this table.
    links: {
      client_id: { field: 'Client', to: 'clients' },
    },
    // Linked record, many to many: a join table.
    joins: [
      { field: 'Team', table: 'project_members', ownColumn: 'project_id', to: 'people', otherColumn: 'person_id' },
    ],
    // Attachment fields: copied into Supabase Storage by "npm run attachments".
    attachments: [{ field: 'Brief', table: 'project_files', ownColumn: 'project_id' }],
    computed: [
      { field: 'Hours Logged', view: 'project_summary', column: 'hours_logged' },
      { field: 'Hours Remaining', view: 'project_summary', column: 'hours_remaining' },
    ],
  },
  {
    airtable: 'Tasks',
    table: 'tasks',
    columns: {
      title: { field: 'Title', type: 'text' },
      status: {
        field: 'Status',
        type: 'enum',
        values: { 'To do': 'todo', Doing: 'doing', Done: 'done' },
        default: 'todo', // used when the cell is blank
      },
      hours: { field: 'Hours', type: 'number', default: 0 },
      due_date: { field: 'Due Date', type: 'date' },
      done: { field: 'Done', type: 'boolean' },
    },
    links: {
      project_id: { field: 'Project', to: 'projects' },
      assignee_id: { field: 'Assignee', to: 'people' },
    },
  },
];
