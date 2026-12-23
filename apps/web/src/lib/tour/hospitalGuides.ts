import type { TourPage } from './types';

/** First tips of the tour, about the parts that stay on the screen on every page. */
export const SHELL_GUIDE: TourPage = {
  route: 'start',
  label: 'Welcome',
  steps: [
    {
      title: 'Welcome to your HMS',
      body: 'This guide opens every page your login can use, one after another, and shows what each part does.',
      points: [
        'It starts by itself only this one time',
        'You see only the pages and buttons your login has',
        'Skip a page or the whole tour whenever you like',
      ],
    },
    {
      at: ['css:aside[aria-label="Application Sidebar"]', 'Open navigation menu'],
      title: 'All your pages are in this menu',
      body: 'Press a heading, such as Clinical Services, to open its pages.',
      points: [
        'A number beside a page is work waiting there',
        'The pin beside a page keeps it at the top',
        'On a phone, press the menu button to open this list',
      ],
    },
    {
      at: ['Select hospital branch', 'Open navigation menu'],
      title: 'Which branch you are in',
      body: 'The branch you are working in is shown here. If you can work in more than one, press it to change.',
    },
    {
      at: 'Open command search palette',
      title: 'Go anywhere quickly',
      body: 'Press this, or Ctrl and K together, then type the name of a page.',
      when: (c) => !c.can('patients.read'),
    },
    {
      at: 'Open command search palette',
      title: 'Find a patient or a page quickly',
      body: 'Press this, or Ctrl and K together, then type a page name, or a patient name, MRN or mobile number.',
      needs: 'patients.read',
    },
    {
      at: 'View clinical alerts',
      title: 'Alerts',
      body: 'Urgent results, waiting patients and messages for you show here. The number is how many need a look.',
    },
    {
      at: ['User profile and account settings', 'Open navigation menu'],
      title: 'Your profile menu',
      body: 'Open this for your account, light or dark colours, and signing out.',
      points: ['To see this guide again, choose "Guide: this page" or "Guide: all pages" here'],
    },
  ],
};

const TABLE = 'css:main table';

export const HOSPITAL_GUIDES: TourPage[] = [
  // ---- Core
  {
    route: '/dashboard',
    label: 'Dashboard',
    steps: [
      {
        at: ['row:Refresh', 'css:main h1'],
        title: 'Choose what the figures cover',
        body: 'Pick the dates, the branch and the department. Every figure on this page follows your choice.',
        when: (c) => c.overview,
      },
      {
        at: 'Hospital Setup Checklist',
        title: 'Finish setting up the hospital',
        body: 'Until everything is ready, a checklist here shows what is still missing. Press an item to go and complete it.',
        when: (c) => c.isAdmin,
      },
      {
        at: 'Quick actions',
        title: 'Start common work from here',
        body: 'These buttons open the work you do most often. Only the ones your login can use are shown.',
      },
      {
        at: ['card:Patient & Clinical Operations', 'Patient & Clinical Operations', 'Financial Overview'],
        title: 'The hospital at a glance',
        body: 'Patients, consultations, beds, money, stock and staff in one place.',
        points: ['Links such as View Billing open the full page', 'Pending Admin Actions lists what waits for an admin'],
        when: (c) => c.overview,
      },
      {
        at: ['card:Department Performance Comparison', 'Department Performance Comparison'],
        title: 'Compare departments',
        body: 'See visits, waiting and completed work for each department. Open takes you to its page.',
        when: (c) => c.overview,
      },
      {
        at: 'css:main h1',
        title: 'Your work for today',
        body: 'This page shows your own numbers for the day, such as patients waiting and work not finished yet.',
        points: ['Press the arrow on a card to open that page', 'The page updates by itself; Refresh updates it now'],
        when: (c) => !c.overview,
      },
    ],
  },
  // ---- Clinical services
  {
    route: '/patients',
    label: 'Patients',
    steps: [
      {
        at: 'Search by MRN, name',
        title: 'Find a patient',
        body: 'Type an MRN, name, mobile, email or ABHA number. Gender and Status make the list shorter.',
      },
      {
        at: 'Register Patient',
        title: 'Register a new patient',
        body: 'Four short steps: patient details, address and insurance, emergency contact, then allergies.',
        points: [
          'You are warned if a similar patient already exists',
          'No date of birth? Press Use Age instead',
          'A guardian is needed for anyone under 18',
        ],
        needs: 'patients.create',
      },
      {
        at: ['View 360', TABLE],
        title: 'Open the full record',
        body: 'View 360 on a row opens everything about that patient on one page.',
      },
    ],
  },
  {
    route: '/patients/[id]',
    label: 'Patient record',
    fromRecord: true,
    steps: [
      {
        at: 'row:Demographics & IDs',
        title: 'Everything about this patient',
        body: 'Each tab is one part of the record: details, visits, medicines, reports, bills and documents. You see the tabs your login may read.',
      },
      {
        at: 'Start OPD Consultation',
        title: 'Start a visit',
        body: 'Opens a new consultation for this patient.',
        needs: 'opd.consultation.create',
      },
      {
        at: 'Schedule Appointment',
        title: 'Book a visit',
        body: 'Opens the booking form with this patient already chosen.',
        needs: 'scheduling.appointments.create',
      },
      {
        at: 'Edit Patient',
        title: 'Keep the record correct',
        body: 'Change the patient details here. The buttons beside it add an allergy, a clinical alert or a document.',
        points: ['Allergies are shown to doctors and checked when they prescribe'],
        needs: 'patients.update',
      },
      {
        at: 'Merge Record',
        title: 'Join two records of the same person',
        body: 'Moves everything into one record. This is permanent, so check both records first.',
        needs: 'patients.merge',
      },
    ],
  },
  {
    route: '/clinical/documents',
    label: 'Medical Documents',
    steps: [
      {
        at: 'Search Patient Name, UHID',
        title: 'Find a document',
        body: 'Search by patient name, MRN, document name or ID.',
      },
      {
        at: 'Upload Document',
        title: 'Add a document',
        body: 'Choose the patient, the category and type, then attach the file.',
      },
      {
        at: 'Categories',
        title: 'Document categories',
        body: 'Add the groups your hospital uses to sort its documents.',
      },
      {
        at: TABLE,
        title: 'Work with a document',
        body: 'Each row has its own buttons.',
        points: ['Preview or Download the file', 'Edit Metadata corrects its name or type', 'Version History keeps every older copy', 'Archive takes it off the active list'],
      },
    ],
  },
  {
    route: '/opd',
    label: 'OPD Overview',
    steps: [
      {
        at: 'Filter OPD encounters by status',
        title: 'All outpatient visits',
        body: 'Choose a status to see only open or completed visits.',
      },
      {
        at: ['Checked-In Patients Waiting', 'css:main h1'],
        title: 'Patients waiting now',
        body: 'Checked-in patients show at the top. Start Consult opens the visit.',
        needs: 'opd.consultation.create',
      },
      {
        at: ['card:OPD Encounters', 'OPD Encounters'],
        title: 'Open or finish a visit',
        body: 'View opens the visit page. Complete, shown on open visits to those who can consult, closes it.',
      },
      {
        at: 'row:Queue Board',
        title: 'Go to the queue or bookings',
        body: 'Queue Board shows today’s tokens. Appointments shows the bookings.',
      },
    ],
  },
  {
    route: '/opd/consultation/[id]',
    label: 'Consultation',
    fromRecord: true,
    steps: [
      {
        at: ['card:Vitals', 'Vitals'],
        title: 'Vitals',
        body: 'The latest readings are on one line, with a score that warns when a patient is getting worse.',
      },
      {
        at: ['Edit', 'Add vitals', 'Save Vitals'],
        title: 'Record vitals',
        body: 'Open the form, enter the readings and press Save Vitals.',
        needs: ['opd.vitals.create', 'opd.consultation.update'],
      },
      {
        at: ['card:Consultation Notes', 'Notes'],
        title: 'Write your notes',
        body: 'Complaint, history, examination and plan. Press Save Notes. The diagnosis is just below.',
        needs: ['opd.consultation.create', 'opd.consultation.update'],
      },
      {
        at: ['Search medicine', 'css:#panel-rx'],
        title: 'Write the prescription',
        body: 'Search a medicine from your pharmacy, pick it, then tap how much, when and for how long.',
        points: [
          'Morning, Afternoon, Evening and Night are buttons',
          'For syrup, choose how many ml each time',
          'You are warned if the patient is allergic',
          'Press Sign and Send to Pharmacy when finished',
        ],
        needs: 'opd.prescriptions.create',
      },
      {
        at: 'css:[role=tablist][aria-label=Consultation]',
        title: 'The rest of the visit',
        body: 'These tabs hold tests, follow-up and referral. Changing tabs does not lose what you typed.',
        points: ['Tests: orders and results', 'Follow-up: the next visit', 'Referral: a specialist, or advice to admit'],
        needs: ['opd.consultation.create', 'opd.consultation.update'],
      },
      {
        at: ['Complete & Close Encounter', 'Reopen Consultation'],
        title: 'Finish the visit',
        body: 'Closes the visit and adds the consultation fee to the bill. Reopen Consultation brings it back if something was missed.',
        needs: ['opd.consultation.create', 'opd.consultation.update'],
      },
      {
        at: 'Print Rx',
        title: 'Print for the patient',
        body: 'Prints the prescription and visit summary.',
      },
    ],
  },
  {
    route: '/appointments',
    label: 'Appointments',
    steps: [
      {
        at: 'row:Calendar',
        title: 'List or calendar',
        body: 'See the bookings as a list or day by day. The filters below pick a status, doctor, branch or date.',
      },
      {
        at: 'Book Appointment',
        title: 'Book a visit',
        body: 'Choose the patient, doctor, visit type and a free time, then press Confirm Booking.',
        points: ['Times already taken or already past cannot be picked'],
        needs: 'scheduling.appointments.create',
      },
      {
        at: 'Doctor Availability',
        title: 'Is the doctor free?',
        body: 'Shows when a doctor is available before you promise a time.',
      },
      {
        at: ['Check In', 'card:No Appointments Found', TABLE],
        title: 'The patient has arrived',
        body: 'Check In gives the patient a token and puts them in the OPD queue. It works on the day of the visit.',
        needs: 'scheduling.queue.manage',
      },
      {
        at: ['Reschedule', 'View Details', 'card:No Appointments Found', TABLE],
        title: 'Change a booking',
        body: 'Use the buttons on the row to Reschedule or Cancel. Requests made by patients also have Confirm and Reject.',
        needs: 'scheduling.appointments.update',
      },
    ],
  },
  {
    route: '/doctor/schedule',
    label: 'Doctor schedule and leave',
    steps: [
      {
        at: 'My Schedule',
        title: 'Working hours',
        body: 'The days and times patients can be booked. Press Edit Schedule, change them and press Save Working Schedule.',
      },
      {
        at: 'Leave Management',
        title: 'Leave',
        body: 'Send a leave request and follow it until it is approved. Pending leave can be edited or cancelled.',
      },
      {
        at: 'Reports',
        title: 'Schedule and leave reports',
        body: 'Past working days and leave, by day, month or your own dates.',
      },
    ],
  },
  {
    route: '/queue',
    label: 'OPD Queue',
    steps: [
      {
        at: ['row:Status', 'Refresh Queue'],
        title: 'Today’s queue',
        body: 'Everyone checked in today, with a token number. Filter by status or doctor.',
      },
      {
        at: ['Call', 'card:Queue Operator Management Table', 'card:Patients', TABLE],
        title: 'Move the queue',
        body: 'Buttons on each row follow the patient.',
        points: ['Call shows the token on the TV screen', 'Skip puts the patient aside; Recall calls them again', 'Mark No Show if they left', 'Complete ends the visit for that patient'],
        needs: 'scheduling.queue.manage',
      },
      {
        at: ['Start Consult', 'Open Consultation', 'card:Queue Operator Management Table', 'card:Patients', TABLE],
        title: 'See the patient',
        body: 'Start Consult opens the visit page. Open Consultation takes you back to one already started.',
        needs: 'opd.consultation.create',
      },
      {
        at: ['Record Vitals', 'card:Queue Operator Management Table', 'card:Patients', TABLE],
        title: 'Vitals before the doctor',
        body: 'Record Vitals opens the patient’s visit so you can enter the readings while they wait.',
        when: (c) => c.can('opd.vitals.create') && !c.can('opd.consultation.create'),
      },
      {
        at: 'TV Display',
        title: 'Screen for the waiting room',
        body: 'Opens a large token screen to show on a TV: who is being called and who is next.',
        when: (c) => !c.can('opd.consultation.create'),
      },
    ],
  },
  {
    route: '/telemedicine',
    label: 'Video Consultations',
    steps: [
      {
        at: ['card:New Video Consultation', 'New Video Consultation'],
        title: 'Set up a video visit',
        body: 'Pick a video appointment and press Create Session.',
        needs: 'telemedicine.create',
      },
      {
        at: ['Copy Patient Link', 'card:Consultation Sessions', 'Consultation Sessions'],
        title: 'Send the link to the patient',
        body: 'Copy Patient Link and send it. The patient opens it on their phone and agrees to the call.',
      },
      {
        at: ['Start Consult', 'card:Consultation Sessions', 'Consultation Sessions'],
        title: 'Start the call',
        body: 'Press Start Consult. The visit page opens in a new tab, so you can write while you talk. End closes the call.',
        needs: 'telemedicine.consult',
      },
      {
        at: ['Reschedule', 'card:Consultation Sessions', 'Consultation Sessions'],
        title: 'Change a video visit',
        body: 'Move it to another time, or mark it No-show or Cancel.',
        needs: 'telemedicine.update',
      },
    ],
  },
  {
    route: '/operations/emergency',
    label: 'Emergency (ER)',
    steps: [
      {
        at: 'css:main h1',
        title: 'Everyone in emergency',
        body: 'Each card is one patient, with how urgent they are and what stage they are at. The page keeps itself up to date.',
      },
      {
        at: 'Fast-Track ER Intake',
        title: 'A new emergency patient',
        body: 'Register in seconds, even if the name is not known. Link an existing patient if there is one.',
        needs: 'emergency.triage',
      },
      {
        at: ['Triage', 'Update Triage', 'Start Treatment', 'css:main h1'],
        title: 'Follow the patient',
        body: 'The next step shows as a button on the patient’s card.',
        points: ['Triage: urgency level and vitals', 'Start Treatment', 'Disposition: discharge, admit or transfer', 'Admit in IPD opens the admission form'],
        needs: 'emergency.triage',
      },
    ],
  },
  // ---- Inpatient care
  {
    route: '/ipd',
    label: 'IPD Overview',
    steps: [
      {
        at: 'Search patient, MRN, admission',
        title: 'All admitted patients',
        body: 'Search the register by patient, MRN or admission number.',
      },
      {
        at: 'Admit Patient',
        title: 'Admit a patient',
        body: 'Choose the patient, the reason and the doctor, then press Confirm Admission.',
        needs: 'ipd.admissions.create',
      },
      {
        at: ['Assign Bed', TABLE],
        title: 'Give a bed',
        body: 'Assign Bed shows on patients who have no bed yet.',
        needs: ['ipd.admissions.edit', 'ipd.beds.allocate'],
      },
      {
        at: ['Clinical Chart & MAR', TABLE],
        title: 'Open the chart',
        body: 'Clinical Chart & MAR opens the patient’s ward chart, with medicines, nursing notes and rounds.',
      },
    ],
  },
  {
    route: '/ipd/admissions',
    label: 'Admissions',
    steps: [
      {
        at: '+ New Admission',
        title: 'New admission',
        body: 'Choose the patient, the reason and the type of admission.',
        needs: 'ipd.admissions.create',
      },
      {
        at: 'Search by admission #',
        title: 'Find an admission',
        body: 'Search by admission number, patient name or MRN.',
      },
      {
        at: ['Transfer', 'Assign Bed', TABLE],
        title: 'Beds and transfers',
        body: 'Assign Bed gives a first bed, Transfer moves the patient to another one, and Cancel Request stops an admission not started yet.',
        needs: ['ipd.admissions.edit', 'ipd.beds.allocate'],
      },
      {
        at: ['Chart & MAR', TABLE],
        title: 'Open the ward chart',
        body: 'Chart & MAR on a row opens that patient’s chart.',
      },
    ],
  },
  {
    route: '/ipd/bed-board',
    label: 'Bed Board',
    steps: [
      {
        at: 'css:main h1',
        title: 'Every bed, ward by ward',
        body: 'The colours show which beds are free, taken, being cleaned or under repair.',
      },
      {
        at: '+ Add Ward',
        title: 'Add wards',
        body: 'Create a ward first, with its type, floor and number of beds.',
        needs: 'ipd.wards.create',
      },
      {
        at: '+ Add Bed',
        title: 'Add beds',
        body: 'Add beds to a ward, with the bed number, type and daily rate.',
        needs: 'ipd.beds.create',
      },
      {
        at: ['Transfer', 'Certify Available', 'Mark Clean', 'css:main h1'],
        title: 'Change a bed',
        body: 'Use the buttons on the bed.',
        points: ['Transfer moves the patient to a free bed', 'Mark Clean sends a free bed for cleaning', 'Certify Available puts it back in use', 'Maintenance and Restore are for repairs'],
        needs: ['ipd.admissions.edit', 'ipd.beds.allocate'],
      },
    ],
  },
  {
    route: '/ipd/nursing',
    label: 'Nursing Station',
    steps: [
      {
        at: 'Search patient, bed number',
        title: 'Your ward list',
        body: 'Every admitted patient, with tasks due, allergies and the last handover note.',
      },
      {
        at: ['Open MAR', 'Administer MAR', TABLE],
        title: 'Give medicines',
        body: 'Opens the medicine sheet of that patient. The number is how many doses are due.',
        needs: ['ipd.nursing.administer', 'ipd.medication.read'],
      },
      {
        at: ['Record Vitals (NEWS2)', TABLE],
        title: 'Record vitals',
        body: 'Enter the readings and the warning score is worked out for you.',
        needs: 'ipd.nursing.create',
      },
      {
        at: ['Log Handover', TABLE],
        title: 'Hand over the shift',
        body: 'Write what the next nurse must know about the patient.',
        needs: 'ipd.nursing.create',
      },
    ],
  },
  {
    route: '/ipd/rounds',
    label: 'Doctor Rounds',
    steps: [
      {
        at: 'Search patient, MRN, bed',
        title: 'Patients to see today',
        body: 'All admitted patients with their bed and latest warning score.',
      },
      {
        at: ['Document Round', TABLE],
        title: 'Write a round note',
        body: 'Document Round records how the patient is, your findings and the plan.',
        needs: 'ipd.rounds.create',
      },
      {
        at: ['Chart & MAR', TABLE],
        title: 'See the whole chart',
        body: 'Medicines, nursing notes, fluids and earlier rounds are in the chart.',
      },
    ],
  },
  {
    route: '/ipd/chart/[id]',
    label: 'Ward chart',
    fromRecord: true,
    steps: [
      {
        at: 'row:MAR (Medication Admin)',
        title: 'The patient’s ward chart',
        body: 'Each tab is one part of the stay: medicines, nursing, fluids, rounds, care plans and discharge.',
      },
      {
        at: ['+ Prescribe Medication Order', 'MAR (Medication Admin)'],
        title: 'Order medicines',
        body: 'Add a medicine with dose, route and how often. Import Signed OPD Rx brings in what was already prescribed.',
        needs: 'ipd.medication.create',
      },
      {
        at: ['Administer Due Dose', 'Administer Dose', 'MAR (Medication Admin)'],
        title: 'Give a dose',
        body: 'You check patient, medicine, dose, route and time, then sign.',
        needs: 'ipd.nursing.administer',
      },
      {
        at: 'Nursing Assessments',
        title: 'Nursing notes and vitals',
        body: 'Record an assessment here. Fluids in and out are in the next tab.',
        needs: 'ipd.nursing.create',
      },
      {
        at: 'Doctor Rounds',
        title: 'Daily rounds',
        body: 'Write today’s note and read the earlier ones.',
        needs: 'ipd.rounds.create',
      },
      {
        at: 'Discharge & Summary',
        title: 'Send the patient home',
        body: 'Save the discharge summary first. Bills must be cleared and due doses finished before you can confirm the discharge.',
        needs: 'ipd.admissions.edit',
      },
    ],
  },
  {
    route: '/icu',
    label: 'ICU',
    steps: [
      {
        at: ['card:Recent ICU Flowsheet Assessments', 'Recent ICU Flowsheet Assessments'],
        title: 'ICU readings',
        body: 'The latest readings of every ICU patient, with alarms and fluid balance.',
      },
      {
        at: 'Record Observation',
        title: 'Record a reading',
        body: 'Enter bedside vitals, ventilator settings and fluids. Alarms are worked out for you.',
        needs: ['icu.create', 'ipd.nursing.create'],
      },
      { at: 'Bed Board', title: 'See the beds', body: 'Opens the bed board of the hospital.' },
    ],
  },
  {
    route: '/ipd/discharge-summary',
    label: 'Discharge Summary',
    steps: [
      {
        at: 'row:All Discharges',
        title: 'Where each summary stands',
        body: 'The tabs show summaries not started, in draft, waiting for approval and completed.',
      },
      {
        at: ['Create Summary', TABLE],
        title: 'Write a summary',
        body: 'Create Summary opens the form: diagnosis, hospital course, medicines, instructions and follow-up. Save Draft keeps it for later.',
        needs: ['ipd.admissions.edit', 'ipd.rounds.create', 'ipd.nursing.create'],
      },
      {
        at: ['Approve', 'Finalize Discharge', TABLE],
        title: 'Approve and finish',
        body: 'Submit sends a draft for approval. After Approve, Finalize Discharge completes the stay and locks the summary.',
        needs: ['ipd.admissions.edit', 'ipd.rounds.create'],
      },
      {
        at: ['Preview', TABLE],
        title: 'Print or share',
        body: 'Preview shows the A4 page. PDF downloads a completed summary.',
      },
    ],
  },
  {
    route: '/operations/ot',
    label: 'Operation Theatre',
    steps: [
      {
        at: ['card:Operating Theatre Live Status', 'Operating Theatre Live Status'],
        title: 'Theatres right now',
        body: 'Shows which theatres are free and which are in use.',
      },
      {
        at: '+ Add Theatre',
        title: 'Add a theatre',
        body: 'Set up each operating theatre once, with its name, code and type.',
        needs: 'ot.theatres.create',
      },
      {
        at: '+ Surgery Request',
        title: 'Ask for a surgery',
        body: 'Send a request with the patient, procedure and diagnosis.',
        needs: 'ot.requests.create',
      },
      {
        at: 'Schedule OT Slot',
        title: 'Book the theatre',
        body: 'Book from a pending request or directly for a patient. A clash with another surgery is caught for you.',
        needs: 'ot.schedules.create',
      },
      {
        at: ['Assign Team', 'WHO Checklist', 'Surgical Schedule & Operative Worklist'],
        title: 'Run the surgery',
        body: 'Use the buttons on the row, in this order.',
        points: ['Assign Team', 'WHO Checklist, the safety check', 'Start Surgery, then Complete Surgery', 'Anaesthesia records the anaesthesia'],
        needs: 'ot.schedules.update',
      },
      {
        at: ['Op Note', 'Surgical Schedule & Operative Worklist'],
        title: 'Write the operation note',
        body: 'Op Note records what was found and done. Implants records anything placed in the patient.',
        needs: 'ot.notes.create',
      },
    ],
  },
  // ---- Diagnostics
  {
    route: '/laboratory',
    label: 'Laboratory',
    steps: [
      {
        at: ['card:Urgent Panic / Critical Values', 'Urgent Panic / Critical Values'],
        title: 'Dangerous results first',
        body: 'Results that need a doctor at once show here. Tell the doctor, then press Acknowledge and note who you told.',
      },
      {
        at: ['card:Recent Samples & Reports', 'Recent Samples & Reports'],
        title: 'Latest samples',
        body: 'Follow each sample. Finished reports can be opened as a PDF.',
      },
      {
        at: 'row:Worklist & Result Entry',
        title: 'The other lab pages',
        body: 'The worklist is where tests are done. The catalog holds tests, prices and normal ranges.',
      },
    ],
  },
  {
    route: '/laboratory/worklist',
    label: 'Lab worklist',
    steps: [
      {
        at: 'row:All Orders',
        title: 'Follow the tests',
        body: 'The tabs follow the work from left to right: to collect, in process, to validate, completed. Critical results have their own tab.',
      },
      {
        at: 'Search by Test, Patient',
        title: 'Find a test',
        body: 'Search by test name, patient or MRN.',
      },
      {
        at: ['Collect Sample', TABLE],
        title: 'Collect the sample',
        body: 'Collect Sample gives the sample a barcode and moves it to In Process.',
        needs: 'laboratory.samples.collect',
      },
      {
        at: ['Upload Report', TABLE],
        title: 'Add the result',
        body: 'Upload Report attaches the finished report to the test and marks it verified.',
        needs: 'laboratory.results.enter',
      },
      {
        at: ['Validate', TABLE],
        title: 'Check a result',
        body: 'Validate confirms a result. A critical value must be acknowledged first with Ack Critical.',
        needs: 'laboratory.validate',
      },
      {
        at: ['View Report', TABLE],
        title: 'Read or print',
        body: 'View Report shows the finished report, with Print Report and Download PDF.',
      },
    ],
  },
  {
    route: '/laboratory/catalog',
    label: 'Lab test catalog',
    steps: [
      {
        at: 'css:main h1',
        title: 'All tests of this hospital',
        body: 'Each test with its price and normal ranges. High and low results are marked using these ranges.',
      },
      {
        at: 'Add Test',
        title: 'Add or change a test',
        body: 'Enter the name, price and each reading with its normal and critical limits. Edit and Deactivate are on every test.',
        needs: 'laboratory.catalog.manage',
      },
    ],
  },
  {
    route: '/radiology',
    label: 'Radiology & Scans',
    steps: [
      {
        at: ['card:Recent Imaging Studies', 'Recent Imaging Studies'],
        title: 'Latest scans',
        body: 'Each X-ray or scan with its patient, priority and status.',
      },
      {
        at: 'Imaging Worklist',
        title: 'Go to the scan work',
        body: 'The worklist is where scans are done and reported.',
      },
    ],
  },
  {
    route: '/radiology/worklist',
    label: 'Radiology worklist',
    steps: [
      {
        at: 'Search patient, MRN, or study',
        title: 'Find a scan',
        body: 'Search by patient, MRN or study.',
      },
      {
        at: '+ New Imaging Order',
        title: 'Order a scan',
        body: 'Choose the patient, the scan and the reason. You are asked to confirm if the same scan was ordered already.',
        needs: 'radiology.orders.create',
      },
      {
        at: ['Perform Study', 'Schedule', TABLE],
        title: 'Do the scan',
        body: 'Schedule sets the time and Perform Study marks it as done. Images holds the pictures of the study.',
        needs: 'radiology.perform',
      },
      {
        at: ['Draft Report', TABLE],
        title: 'Write the report',
        body: 'Draft Report records the findings and your conclusion.',
        needs: 'radiology.report.create',
      },
      {
        at: ['Sign & Verify', TABLE],
        title: 'Sign the report',
        body: 'Sign & Verify makes the report final, so doctors and the patient can read it.',
        needs: 'radiology.report.verify',
      },
    ],
  },
  // ---- Pharmacy and supplies
  {
    route: '/pharmacy',
    label: 'Pharmacy',
    steps: [
      {
        at: 'Prescription Queue',
        title: 'Prescriptions from doctors',
        body: 'Opens the prescriptions waiting for medicines. The number is how many are waiting.',
      },
      {
        at: 'Walk-in POS Sale',
        title: 'Sell without a prescription',
        body: 'Add the medicines, choose how the customer pays, press Complete POS Sale and print the receipt.',
        needs: 'pharmacy.pos',
      },
      {
        at: ['card:Recent Pharmacy Dispensings', 'Recent Pharmacy Dispensings', 'No Dispensings Recorded'],
        title: 'Medicines given out',
        body: 'Print the slip again here.',
      },
      {
        at: ['Return', 'Recent Pharmacy Dispensings', 'No Dispensings Recorded'],
        title: 'Take medicines back',
        body: 'Return puts the medicines back into stock and records the reason.',
        needs: 'pharmacy.dispense',
      },
    ],
  },
  {
    route: '/pharmacy/prescriptions',
    label: 'Prescription Queue',
    steps: [
      {
        at: 'Search by Patient, MRN, or Rx',
        title: 'Find a prescription',
        body: 'Search by patient, MRN or prescription number.',
      },
      {
        at: ['Dispense', TABLE, 'No Prescriptions Waiting'],
        title: 'Give the medicines',
        body: 'Dispense matches each medicine with your stock and picks the batch that expires first. Check the quantity and press Confirm & Dispense.',
        points: ['If something is out of stock, Create Prefilled Indent asks for more'],
        needs: 'pharmacy.dispense',
      },
      {
        at: ['Print', TABLE, 'No Prescriptions Waiting'],
        title: 'Print the prescription',
        body: 'Print on a row gives a paper copy.',
      },
    ],
  },
  {
    route: '/inventory',
    label: 'Stock & Stores',
    steps: [
      {
        at: 'row:Product Catalog',
        title: 'Three views of your stock',
        body: 'Product Catalog lists the items, FEFO Batch Tracking shows batches by expiry date, and the ledger shows every movement.',
      },
      {
        at: 'Add Storage Location',
        title: 'Start with a store',
        body: 'Add the places where stock is kept, such as the pharmacy or the main store.',
        needs: 'inventory.adjust',
      },
      {
        at: 'New Item',
        title: 'Then add items',
        body: 'Add each medicine or supply with its unit and the level at which to reorder.',
        needs: 'inventory.adjust',
      },
      {
        at: 'Receive Stock Batch',
        title: 'Then receive stock',
        body: 'Enter the batch number, quantity, rates and expiry. Doctors see medicines that are in the pharmacy store when they prescribe.',
        needs: 'inventory.adjust',
      },
      {
        at: 'row:Transfer Stock',
        title: 'Move or correct stock',
        body: 'Transfer Stock moves items between stores. Stock Adjustment corrects a count or writes off damage, with a reason.',
        needs: 'inventory.adjust',
      },
    ],
  },
  {
    route: '/operations/cssd',
    label: 'Sterilization (CSSD)',
    steps: [
      {
        at: ['card:Sterilization Cycles', 'Sterilization Cycles'],
        title: 'Every sterilization run',
        body: 'Machine, times, operator and the quality result of each run.',
      },
      {
        at: '+ Start Sterilization Cycle',
        title: 'Start a run',
        body: 'Choose the machine and method, then press Start Cycle.',
        needs: 'cssd.cycles.create',
      },
      {
        at: ['Certify QA', TABLE],
        title: 'Check the result',
        body: 'Certify QA records whether the run passed, before the instruments are used.',
        needs: 'cssd.cycles.update',
      },
    ],
  },
  {
    route: '/operations/dietary',
    label: 'Diet & Kitchen',
    steps: [
      {
        at: 'row:Kitchen Tray Delivery Worklist',
        title: 'Kitchen, orders and diets',
        body: 'The first tab is what the kitchen must serve now. The others list the diet orders and the types of diet.',
      },
      {
        at: '+ Prescribe Diet Order',
        title: 'Order a diet',
        body: 'Choose the patient, the diet and any restrictions, such as low salt.',
        needs: 'dietary.orders.create',
      },
      {
        at: 'Physician Diet Orders',
        title: 'Stop a diet',
        body: 'In this tab, Discontinue ends an active diet order.',
        needs: 'dietary.orders.update',
      },
    ],
  },
  // ---- Billing
  {
    route: '/billing',
    label: 'Billing Summary',
    steps: [
      {
        at: 'Billing summary scope',
        title: 'Money at a glance',
        body: 'Choose today, 7 days, 30 days or all time. The totals follow.',
      },
      {
        at: 'Create Bill',
        title: 'Make a bill',
        body: 'Choose the patient, add the services and press Create Invoice.',
        needs: 'billing.bills.create',
      },
      {
        at: ['card:Recent Invoices', 'Recent Invoices'],
        title: 'Latest bills and receipts',
        body: 'View All opens every bill. View Collections opens every payment.',
      },
    ],
  },
  {
    route: '/billing/invoices',
    label: 'Invoices & Tariffs',
    steps: [
      {
        at: 'Search by Bill #',
        title: 'Find a bill',
        body: 'Search by bill number, patient or MRN.',
      },
      {
        at: ['Pay', TABLE],
        title: 'Take a payment',
        body: 'Pay on a row records cash, card or UPI and gives a receipt.',
        needs: 'billing.payments.create',
      },
      {
        at: 'Collect Advance',
        title: 'Take money in advance',
        body: 'Keep a deposit for a patient. Apply Adv on a bill uses it later.',
        needs: 'billing.payments.create',
      },
      {
        at: ['Finalize', TABLE],
        title: 'Finalize a draft',
        body: 'Finalize turns a draft into a real invoice with a number.',
        needs: 'billing.bills.finalize',
      },
      {
        at: ['Draft Discount', 'Credit Note', TABLE],
        title: 'Discounts and corrections',
        body: 'Draft Discount works before a bill is finalized. After that, use a Credit Note.',
        needs: 'billing.bills.edit',
      },
      {
        at: ['Details', TABLE],
        title: 'See or print a bill',
        body: 'Details shows every charge, Account shows all the patient’s money, and Print or PDF gives a copy.',
      },
    ],
  },
  {
    route: '/billing/payments',
    label: 'Payments & Receipts',
    steps: [
      {
        at: 'Search by Receipt #',
        title: 'Find a payment',
        body: 'Search by receipt, patient or bill number, or filter by status.',
      },
      {
        at: ['Receipt PDF', TABLE],
        title: 'Give the receipt again',
        body: 'Print or Receipt PDF on a row makes another copy.',
      },
      {
        at: ['Refund', TABLE],
        title: 'Give money back',
        body: 'Refund records the amount and the reason.',
        needs: ['billing.bills.update', 'billing.refunds.approve'],
      },
    ],
  },
  {
    route: '/billing/insurance',
    label: 'Insurance Claims',
    steps: [
      {
        at: ['card:Insurance Claims Ledger', 'Insurance Claims Ledger'],
        title: 'Every claim',
        body: 'What was claimed, what was approved and where it stands. Audit shows the history of a claim.',
      },
      {
        at: 'Submit Claim',
        title: 'Send a claim',
        body: 'Choose the bill and the insurer, then press Submit Claim.',
        needs: ['insurance.claims.create', 'insurance.claims.manage'],
      },
      {
        at: ['Adjudicate', 'Settle', TABLE, 'Insurance Claims Ledger'],
        title: 'Record the answer and the money',
        body: 'Adjudicate records what the insurer approved. Settle records the payment when it comes.',
        needs: ['insurance.claims.settle', 'insurance.claims.manage'],
      },
    ],
  },
  // ---- Hospital operations
  {
    route: '/operations/blood-bank',
    label: 'Blood Bank',
    steps: [
      {
        at: 'row:Inventory Grid',
        title: 'Blood bank pages',
        body: 'Stock by blood group, matching, donors, collections, and blood given to patients.',
      },
      {
        at: '+ Register Donor',
        title: 'Add a donor',
        body: 'Record the donor’s details and blood group.',
        needs: 'bloodbank.donors.create',
      },
      {
        at: 'Record Donation',
        title: 'Record a donation',
        body: 'Choose the donor and enter the bag details.',
        needs: 'bloodbank.donations.create',
      },
      {
        at: 'Crossmatch Checker',
        title: 'Check before giving',
        body: 'Compare the patient’s group with a blood unit before you issue it.',
      },
      {
        at: ['Issue Unit', 'Inventory Grid'],
        title: 'Give blood to a patient',
        body: 'Issue Unit on an available unit records which patient receives it.',
        needs: 'bloodbank.issue.create',
      },
    ],
  },
  {
    route: '/operations/procurement',
    label: 'Purchasing',
    steps: [
      {
        at: 'row:Purchase Requests',
        title: 'From request to delivery',
        body: 'The tabs follow a purchase: requests, orders, goods received, and your suppliers.',
      },
      {
        at: '+ Register New Vendor',
        title: 'Add a supplier',
        body: 'Add who you buy from before you place an order.',
        needs: 'procurement.create_po',
      },
      {
        at: 'New Requisition (PR)',
        title: 'Ask to buy',
        body: 'List what is needed. Someone then presses Approve or Reject on the request.',
        needs: 'procurement.create_po',
      },
      {
        at: 'Issue PO',
        title: 'Order from the supplier',
        body: 'Choose the supplier, items and prices.',
        needs: 'procurement.create_po',
      },
      {
        at: 'Receive Goods (GRN)',
        title: 'Goods have arrived',
        body: 'Enter the batches and expiry dates. The stock goes up when you press Confirm & Restock Batch.',
        needs: 'procurement.receive_grn',
      },
    ],
  },
  {
    route: '/finance/assets',
    label: 'Equipment & Maintenance',
    steps: [
      {
        at: 'row:Equipment Register',
        title: 'Equipment and repairs',
        body: 'The first tab lists every machine. The second lists repair and calibration work.',
      },
      {
        at: 'Register Device',
        title: 'Add a machine',
        body: 'Record its name, department, model and serial number.',
        needs: 'assets.manage',
      },
      {
        at: 'Report Breakdown',
        title: 'Something is broken',
        body: 'Describe the problem and a repair job is created. Resolve & Certify closes the job when it works again.',
        needs: 'assets.manage',
      },
    ],
  },
  {
    route: '/operations/housekeeping',
    label: 'Housekeeping',
    steps: [
      {
        at: ['card:Cleaning Tasks Queue', 'Cleaning Tasks Queue'],
        title: 'Cleaning to do',
        body: 'Every cleaning job with its place, priority and status.',
      },
      {
        at: '+ Request Cleaning Task',
        title: 'Ask for cleaning',
        body: 'Give the place, the type of cleaning and how urgent it is.',
        needs: 'housekeeping.tasks.create',
      },
      {
        at: ['Start Clean', 'Verify QA', TABLE],
        title: 'Do the job',
        body: 'Start Clean, then Complete Task. For a bed, Complete & Release Bed makes it free again. Verify QA confirms the work.',
        needs: 'housekeeping.tasks.update',
      },
    ],
  },
  {
    route: '/operations/ambulance',
    label: 'Ambulance',
    steps: [
      {
        at: 'row:Vehicle Fleet',
        title: 'Vehicles and trips',
        body: 'See which ambulances are free, and the record of every trip.',
      },
      {
        at: '+ Add Vehicle',
        title: 'Add an ambulance',
        body: 'Enter the vehicle number and type.',
        needs: 'ambulance.trips.create',
      },
      {
        at: 'Dispatch Ambulance',
        title: 'Send an ambulance',
        body: 'Choose a free vehicle, the pickup place and the destination.',
        needs: 'ambulance.trips.create',
      },
      {
        at: 'Dispatch & Trips Log',
        title: 'Follow the trip',
        body: 'In this tab, press En Route, Arrived at Scene and Complete Trip as it happens.',
        needs: 'ambulance.trips.update',
      },
    ],
  },
  // ---- Workforce and administration
  {
    route: '/hr/employees',
    label: 'Staff HR & Payroll',
    steps: [
      {
        at: 'row:Staff Directory',
        title: 'All staff work in one page',
        body: 'The tabs hold the staff list, licences, attendance, leave and payroll.',
      },
      {
        at: 'Add Staff Member',
        title: 'Add a staff member',
        body: 'Save the profile and you are shown a login with a temporary password. Note it then; it is shown once.',
        needs: 'hr.employees.manage',
      },
      {
        at: 'Credentials Compliance',
        title: 'Licences that expire',
        body: 'See which licences are expired or expire within 90 days, and add new ones.',
      },
      {
        at: 'Biometric Attendance',
        title: 'Attendance',
        body: 'Check-in and check-out times. Log Biometric Punch adds one by hand.',
        needs: 'hr.roster.manage',
      },
      {
        at: 'Leave Approvals',
        title: 'Leave',
        body: 'Approve or reject leave requests here.',
      },
      {
        at: 'Payroll & Payslips',
        title: 'Salaries',
        body: 'Run Payroll Cycle works out the month, then Approve, then Mark Paid.',
        needs: 'hr.employees.manage',
      },
    ],
  },
  {
    route: '/approvals',
    label: 'Approvals Inbox',
    steps: [
      {
        at: ['Filter by approval category', 'css:main h1'],
        title: 'Everything waiting for a decision',
        body: 'Large discounts, refunds, purchases, leave, journals and privacy requests. Filter by type or by status.',
      },
      {
        at: ['Approve', 'css:main h1'],
        title: 'Approve or reject',
        body: 'Add a comment if you wish, then press Approve or Reject. The person who asked cannot approve their own request.',
        needs: 'approvals.decide',
      },
    ],
  },
  {
    route: '/finance/ledger',
    label: 'Accounts',
    steps: [
      {
        at: 'row:General Ledger Journals',
        title: 'The hospital’s accounts',
        body: 'Journals, the list of accounts, the trial balance, and money owed to you and by you.',
      },
      {
        at: 'New Journal Entry',
        title: 'Post an entry',
        body: 'Add the lines. Debit and credit must be equal before you can post.',
        needs: 'finance.journals.post',
      },
      {
        at: 'Chart of Accounts',
        title: 'Add an account',
        body: 'Add GL Account is in this tab.',
        needs: 'finance.journals.post',
      },
    ],
  },
  {
    route: '/crm/feedback',
    label: 'Patient Feedback',
    steps: [
      {
        at: 'row:Feedback Queue',
        title: 'What patients say',
        body: 'All feedback, complaints that must be answered within 48 hours, and satisfaction scores.',
      },
      {
        at: 'Log Feedback',
        title: 'Add feedback yourself',
        body: 'Record what a patient told you in person or by phone.',
      },
      {
        at: ['Resolve', TABLE],
        title: 'Close a complaint',
        body: 'Resolve on a row records what was done about it.',
      },
    ],
  },
  {
    route: '/analytics',
    label: 'Reports & Analytics',
    steps: [
      {
        at: 'row:Last 7 Days',
        title: 'Choose the period',
        body: 'Pick today, 7 days, 30 days, all time or your own dates. You can also choose a branch.',
      },
      {
        at: 'row:Executive Overview',
        title: 'Reports by subject',
        body: 'Each tab is one subject: money, patients, tests, stock and staff, and trends.',
      },
      {
        at: 'Custom Report Builder',
        title: 'Make your own report',
        body: 'Choose what to show, press Run Query, and save it to use again.',
        needs: 'analytics.custom_reports.manage',
      },
      {
        at: 'Scheduled Reports',
        title: 'Reports by email',
        body: 'Send a report to a user of this hospital on a fixed schedule.',
        needs: 'analytics.schedules.manage',
      },
      {
        at: 'Export Report',
        title: 'Download a report',
        body: 'Save the figures as a file.',
        needs: 'analytics.export',
      },
    ],
  },
  {
    route: '/settings/import',
    label: 'Import Data (CSV)',
    steps: [
      {
        at: 'row:1. Master Patients',
        title: 'Bring in your old data',
        body: 'Import patients, medicines, prices and staff from a CSV file, one type at a time.',
      },
      {
        at: ['Insert Header Template', 'Insert Headers'],
        title: 'Use the right columns',
        body: 'This fills in the column names the file must have.',
      },
      {
        at: 'Dry-Run Validate',
        title: 'Check before you save',
        body: 'Shows mistakes row by row. Nothing is saved yet.',
      },
      {
        at: 'Commit Import',
        title: 'Save the data',
        body: 'Works only when every row is correct and you have confirmed.',
      },
    ],
  },
  {
    route: '/settings/hospital',
    label: 'Hospital Settings',
    steps: [
      {
        at: ['Hospital Display Name', 'css:main h1'],
        title: 'Hospital details',
        body: 'Name, address, phone and colours. These show on screens, bills and prescriptions.',
      },
      {
        at: ['Default Consultation Fee', 'GST %'],
        title: 'Fees and tax',
        body: 'The usual consultation fee, GST and the line printed at the bottom of bills.',
      },
      {
        at: ['OPD Start Time', 'css:main h1'],
        title: 'OPD timings',
        body: 'When the outpatient department opens and closes.',
      },
      {
        at: ['Legal & Official Registration', 'Save Legal Details'],
        title: 'Legal details',
        body: 'Registration, PAN, GST and licence numbers. Press Save Legal Details when you finish.',
        points: ['Every section has its own Save button'],
      },
    ],
  },
  {
    route: '/settings/integrations',
    label: 'Integrations',
    steps: [
      {
        at: 'css:main h1',
        title: 'Outside services',
        body: 'SMS, email, payments, ABDM and scan viewers. Each one shows whether it is ready.',
      },
      {
        at: ['Configure', 'css:main h1'],
        title: 'Connect a service',
        body: 'Configure saves the details you got from the provider. Test Connection checks that they work.',
        needs: 'settings.update',
      },
    ],
  },
  {
    route: '/settings/audit',
    label: 'Audit Logs',
    steps: [
      {
        at: ['row:Filter by action, entity', TABLE],
        title: 'Who did what, and when',
        body: 'Every important action is recorded and cannot be changed. Search by action, type or record.',
      },
    ],
  },
  {
    route: '/settings/privacy',
    label: 'Privacy & DPDP Rights',
    steps: [
      {
        at: 'row:Notices & Purposes',
        title: 'Patient privacy',
        body: 'What the privacy law asks of the hospital, in four tabs.',
      },
      {
        at: 'Data Principal Rights',
        title: 'Requests from patients',
        body: 'A patient may ask for their data or ask to erase it. Check who they are first, then complete the request.',
      },
      {
        at: 'Retention & Sweeps',
        title: 'How long data is kept',
        body: 'Run Dry-Run Sweep only shows what would be removed. Execute Retention Sweep really removes it.',
      },
      {
        at: 'Audit, DPA & Incidents',
        title: 'Incidents and agreement',
        body: 'Report a data incident here and accept the data agreement.',
      },
    ],
  },
  {
    route: '/hospitals',
    label: 'Hospital Master',
    steps: [
      {
        at: ['card:Campus Branches', 'Campus Branches'],
        title: 'Your branches',
        body: 'New Branch adds one, up to the number in your licence.',
      },
      {
        at: ['card:Departments', 'Add Dept'],
        title: 'Departments',
        body: 'Choose a branch, then Add Dept. Disable hides a department that is no longer used.',
      },
      {
        at: 'Hospital Settings',
        title: 'Name, fees and legal details',
        body: 'These are on the Hospital Settings page.',
      },
    ],
  },
  {
    route: '/users',
    label: 'Users & Roles',
    steps: [
      {
        at: ['css:main table', 'css:main h1'],
        title: 'Everyone who can log in',
        body: 'Each person with their role, branch and whether their login is active.',
      },
      {
        at: 'Add User',
        title: 'Give someone a login',
        body: 'Enter their name, email, role and branch. For a doctor, choose the type of doctor and the areas they may open.',
        needs: 'staff.create',
      },
      {
        at: ['Edit Access', TABLE],
        title: 'Change or stop a login',
        body: 'The buttons on each row do this.',
        points: ['Edit Access changes the role', 'Deactivate stops the login; Activate brings it back', 'Reset Password sets a new password', 'Reset Two-Step Login helps someone who lost their phone'],
        needs: ['roles.assign', 'staff.update'],
      },
      {
        at: 'Roles & Permissions',
        title: 'What each role can do',
        body: 'Open this tab to see roles, copy one with Clone, or make your own with Create Role.',
        needs: ['roles.create', 'roles.update'],
      },
    ],
  },
  {
    route: '/account',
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
];

/** Last tip, after every page has been shown. */
export const HOSPITAL_END: TourPage = {
  route: 'end',
  label: 'All done',
  steps: [
    {
      at: ['User profile and account settings', 'Open navigation menu'],
      title: 'You have seen every page',
      body: 'This guide will not start by itself again. To see it once more, open your profile menu.',
      points: ['"Guide: this page" explains the page you are on', '"Guide: all pages" starts from the beginning'],
    },
  ],
};
