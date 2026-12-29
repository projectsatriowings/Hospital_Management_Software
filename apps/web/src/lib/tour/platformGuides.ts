import type { TourPage } from './types';

export const PLATFORM_START: TourPage = {
  route: 'start',
  label: 'Welcome',
  steps: [
    {
      title: 'Welcome to the platform',
      body: 'From here you run every hospital that uses this software. This guide opens each page and shows what it does.',
      points: ['It starts by itself only this one time', 'Skip a page or the whole tour whenever you like'],
    },
    {
      at: ['css:aside nav', 'Open menu'],
      title: 'All pages are in this menu',
      body: 'Hospitals, modules, licences, branches, activity and privacy. On a phone, press the menu button to open it.',
    },
    {
      at: ['My Account', 'Open menu'],
      title: 'Your account',
      body: 'Change colours, open your account or sign out here. "Guide: this page" and "Guide: all pages" show this guide again.',
    },
  ],
};

export const PLATFORM_GUIDES: TourPage[] = [
  {
    route: '/platform',
    label: 'Overview',
    steps: [
      {
        at: ['row:Filter by organization type', 'css:main h1'],
        title: 'All hospitals at a glance',
        body: 'Live totals across every customer. Filter by type or status.',
      },
      {
        at: ['card:Platform Health & Infrastructure', 'Platform Health & Infrastructure'],
        title: 'Is the system healthy?',
        body: 'Shows whether the database and background jobs are working. Verify Queue Job runs a test now.',
      },
      {
        at: ['card:Module Adoption Across Organizations', 'Module Adoption Across Organizations'],
        title: 'Which modules are used',
        body: 'How many customers have each module. Manage Modules opens the page to change them.',
      },
      {
        at: ['card:Recently Onboarded Customers', 'Recently Onboarded Customers'],
        title: 'New customers and activity',
        body: 'The newest hospitals and the latest changes made on the platform.',
      },
    ],
  },
  {
    route: '/platform/hospitals',
    label: 'Hospitals & Clinics',
    steps: [
      {
        at: 'Search name, code, branch code',
        title: 'Find a customer',
        body: 'Search by name, code or city.',
      },
      {
        at: ['View Details', 'css:main table'],
        title: 'Open a customer',
        body: 'View Details opens everything about that hospital, with buttons to change it.',
        points: [
          'Edit Details, Edit Modules and Manage License',
          'Reset Password for one of its users',
          'Suspend or Deactivate, and Activate again. A reason is needed to stop one',
        ],
      },
    ],
  },
  {
    route: '/platform/onboarding',
    label: 'Add New Hospital',
    steps: [
      {
        at: ['card:Step 1: Organization Details', 'Step 1: Organization Details', 'css:main h1'],
        title: 'Add a hospital in six steps',
        body: 'Details, branches and departments, modules, the first admin, the licence, then a last check.',
      },
      {
        at: ['Next', 'css:main h1'],
        title: 'Move through the steps',
        body: 'Next takes you forward and Previous takes you back. Nothing is created until you press Confirm & Provision Customer at the end.',
        points: ['Note the first admin’s email and password, so the hospital can log in'],
      },
    ],
  },
  {
    route: '/platform/modules',
    label: 'Module Management',
    steps: [
      {
        at: 'Search Organization',
        title: 'Choose the hospital first',
        body: 'Search, then select the customer whose modules you want to change.',
      },
      {
        at: ['Filter modules by name', 'css:main h1'],
        title: 'Turn modules on or off',
        body: 'Tick what the hospital may use. Anything a module depends on is added for you.',
      },
      {
        at: 'Save Customer Modules',
        title: 'Save your change',
        body: 'The hospital sees the new modules after you save.',
      },
    ],
  },
  {
    route: '/platform/licenses',
    label: 'Licenses & Subscriptions',
    steps: [
      {
        at: ['row:Total Customers', 'Total Customers'],
        title: 'Who needs attention',
        body: 'Press a box to see only valid, expiring, expired or missing licences.',
      },
      {
        at: ['Renew', 'Issue', 'css:main table'],
        title: 'Issue or renew',
        body: 'The button on each row sets the new expiry date and how many users, beds and branches are allowed.',
      },
      {
        at: ['Revoke', 'css:main table'],
        title: 'Stop a licence',
        body: 'Revoke ends a licence and asks for a reason. You can issue it again later.',
      },
    ],
  },
  {
    route: '/platform/branches',
    label: 'Branch Management',
    steps: [
      {
        at: 'Search Branches / Customer',
        title: 'Branches of every hospital',
        body: 'Search, or choose one customer to see only its branches.',
      },
      {
        at: 'Add Branch',
        title: 'Add a branch',
        body: 'Choose the customer and enter the name, phone and address.',
      },
    ],
  },
  {
    route: '/platform/activity',
    label: 'Activity Logs',
    steps: [
      {
        at: ['Filter by action', 'css:main table'],
        title: 'What was changed, and by whom',
        body: 'New hospitals, licences, modules and suspensions are all recorded. Filter by action or type.',
      },
    ],
  },
  {
    route: '/platform/privacy',
    label: 'DPDP Privacy & Breaches',
    steps: [
      {
        at: ['row:Governance Overview', 'Governance Overview'],
        title: 'Privacy across all hospitals',
        body: 'Four tabs. You see only totals here, never patient details.',
      },
      {
        at: 'Breach & Delivery',
        title: 'If data was exposed',
        body: 'Log the incident, send the notice, then mark it contained and closed.',
      },
      {
        at: 'Subprocessors',
        title: 'Companies that handle data',
        body: 'Keep the list of outside companies and their agreements.',
      },
      {
        at: 'Customer DPAs',
        title: 'Agreements with hospitals',
        body: 'Activate each hospital’s data agreement with its signed reference.',
      },
    ],
  },
  {
    route: '/platform/account',
    label: 'My Account',
    steps: [
      {
        at: ['card:Change password', 'Change password'],
        title: 'Change your password',
        body: 'Enter the current password, then the new one twice.',
      },
      {
        at: ['card:Two-step login', 'Two-step login'],
        title: 'Make your login safer',
        body: 'With two-step login, a code from your phone is asked as well as the password. Keep the recovery codes safe.',
      },
    ],
  },
  {
    route: '/platform/plans',
    label: 'Pricing & Plans',
    steps: [
      {
        title: 'Manage subscription plans',
        body: 'Configure standard tiers, included modules, and pricing for hospitals and clinics.',
      },
    ],
  },
];

export const PLATFORM_END: TourPage = {
  route: 'end',
  label: 'All done',
  steps: [
    {
      at: ['Guide: all pages', 'Open menu'],
      title: 'You have seen every page',
      body: 'This guide will not start by itself again. Use "Guide: this page" or "Guide: all pages" in the menu to see it once more.',
    },
  ],
};
