import type { TourPage } from './types';

/** The portal is one address with tabs, so each tab is a page here. */
export const PORTAL_START: TourPage = {
  route: 'start',
  label: 'Welcome',
  steps: [
    {
      title: 'Welcome to your patient portal',
      body: 'Your visits, prescriptions, reports and bills are all here. This short guide shows each part.',
      points: ['It starts by itself only this one time', 'You can skip it whenever you like'],
    },
    {
      at: 'row:Overview',
      title: 'Six parts',
      body: 'Press a name to open that part. The number shows how many entries it has.',
    },
  ],
};

export const PORTAL_GUIDES: TourPage[] = [
  {
    route: '/portal#overview',
    label: 'Overview',
    steps: [
      {
        at: ['row:Upcoming Visits', 'Upcoming Visits'],
        title: 'Your health at a glance',
        body: 'Coming visits, prescriptions, reports and money due. Press a box to open it.',
      },
    ],
  },
  {
    route: '/portal#profile',
    label: 'Profile & Allergies',
    steps: [
      {
        at: ['card:Personal & Contact Details', 'Personal & Contact Details'],
        title: 'Check your details',
        body: 'If something is wrong, tell the hospital from the Bills & Privacy part.',
      },
      {
        at: ['card:Recorded Allergies', 'Recorded Allergies'],
        title: 'Your allergies',
        body: 'Doctors see this list. If an allergy is missing, tell the hospital before you take a new medicine.',
      },
    ],
  },
  {
    route: '/portal#appointments',
    label: 'Appointments',
    steps: [
      {
        at: ['New Appointment', 'Book Appointment'],
        title: 'Book a visit',
        body: 'Choose the branch, department, doctor, date and time, then press Confirm Appointment.',
      },
      {
        at: ['Cancel', 'New Appointment', 'Book Appointment'],
        title: 'Your visits',
        body: 'All your visits are listed here. A visit that has not started has a Cancel button.',
      },
    ],
  },
  {
    route: '/portal#history',
    label: 'Medical History',
    steps: [
      {
        at: ['card:Clinical Encounters & Diagnoses', 'Clinical Encounters & Diagnoses'],
        title: 'Past visits',
        body: 'What the doctor found and wrote at each visit. Your prescriptions are further down.',
      },
    ],
  },
  {
    route: '/portal#reports',
    label: 'Lab & Radiology',
    steps: [
      {
        at: ['Download Report', 'card:Verified Laboratory Reports', 'Verified Laboratory Reports'],
        title: 'Your reports',
        body: 'Lab and scan reports show here once the hospital has checked them. Download Report shows when a file is attached.',
      },
      {
        at: ['Upload Document', 'Document Type'],
        title: 'Add your own report',
        body: 'Upload a report from another hospital or lab so your doctor can read it.',
      },
    ],
  },
  {
    route: '/portal#billing',
    label: 'Bills & Privacy',
    steps: [
      {
        at: ['card:Bills & Invoices', 'Bills & Invoices'],
        title: 'Your bills',
        body: 'What was billed, what you have paid and what is still due.',
      },
      {
        at: ['card:Privacy & DPDP Consents', 'Privacy & DPDP Consents'],
        title: 'Your permissions',
        body: 'What you agreed the hospital may do with your data. Withdraw takes a permission back.',
      },
      {
        at: ['card:Submit Support / Record Correction Request', 'Submit Request'],
        title: 'Ask the hospital',
        body: 'Write here to correct your details or ask for a report.',
      },
    ],
  },
];

export const PORTAL_END: TourPage = {
  route: 'end',
  label: 'All done',
  steps: [
    {
      at: 'Guide',
      title: 'That is everything',
      body: 'This guide will not start by itself again. Press Guide here to see it once more.',
    },
  ],
};
