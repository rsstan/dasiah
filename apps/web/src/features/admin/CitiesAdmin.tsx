// Cities for the administrator (docs/plan.md B.5): the cities with their grid, timetable, feed
// sources and car routing; showing or hiding a city; adding a city found by name (boundary from
// OpenStreetMap, checked on a small map), then its feed source and, if needed, its OSRM server.
import { Suspense, useState, type FormEvent } from 'react';
import { describeError } from '../../shared/api/client.ts';
import { hasErrors, serverFieldErrors, type FieldErrors } from '../../shared/lib/validation.ts';
import { Badge, Button, Dialog, Select, Skeleton, Table, TextField } from '../../shared/ui/index.ts';
import { AreaPreview } from '../map/index.ts';
import {
  useAddFeedSource,
  useAdminCities,
  useBoundarySearch,
  useCarRouting,
  useCreateCity,
  useSetCarRouting,
  useUpdateCity,
  type AdminCity,
  type BoundaryCandidate,
  type CarRouting,
} from './api.ts';
import {
  suggestCode,
  validateCity,
  validateFeedSource,
  validateOsrmUrl,
  type CityField,
  type SourceField,
} from './validation.ts';

/** IANA time zones the browser knows, for the time zone of a new city. */
export const TIME_ZONES: readonly string[] =
  typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC'];

export const ROUTING_LABEL: Record<CarRouting['source'], string> = {
  admin: 'set here',
  configuration: 'own server',
  default: 'public server',
  none: 'none',
};

export function CitiesAdmin() {
  const cities = useAdminCities();
  const routing = useCarRouting();
  const [sourceFor, setSourceFor] = useState<AdminCity | undefined>(undefined);
  const [routingFor, setRoutingFor] = useState<AdminCity | undefined>(undefined);
  const rows = cities.data ?? [];
  const routeOf = (code: string) => routing.data?.find((r) => r.cityCode === code);

  return (
    <section className="cities-admin" aria-labelledby="cities-admin-title">
      <h3 id="cities-admin-title">Cities</h3>
      {cities.isPending && <Skeleton lines={2} variant="card" />}
      {cities.isError && <p className="form-error">{describeError(cities.error)}</p>}
      {rows.length > 0 && (
        <Table<AdminCity>
          className="cities"
          caption="Cities and their data"
          rows={rows}
          rowKey={(c) => c.code}
          columns={[
            { header: 'City', rowHeader: true, cell: (c) => `${c.name} (${c.code})` },
            { header: 'Cells', align: 'end', optional: true, cell: (c) => c.cellCount.toLocaleString('en') },
            {
              header: 'Timetable',
              cell: (c) => (c.activeFeed === null ? 'none' : `${c.activeFeed.validFrom} – ${c.activeFeed.validTo}`),
            },
            {
              header: 'Feed sources',
              optional: true,
              cell: (c) => (c.feedSources.length === 0 ? 'none' : c.feedSources.map((s) => s.code).join(', ')),
            },
            {
              header: 'Car routing',
              cell: (c) => {
                const r = routeOf(c.code);
                return r === undefined ? '—' : <span title={r.osrmUrl ?? undefined}>{ROUTING_LABEL[r.source]}</span>;
              },
            },
            { header: 'Shown', cell: (c) => <VisibilityToggle city={c} /> },
            {
              header: 'Actions',
              cell: (c) => (
                <span className="row-actions">
                  <Button size="sm" onClick={() => setSourceFor(c)}>
                    Add feed source
                  </Button>
                  <Button size="sm" onClick={() => setRoutingFor(c)}>
                    Car routing
                  </Button>
                </span>
              ),
            },
          ]}
        />
      )}
      <AddCityForm />
      {sourceFor !== undefined && <FeedSourceDialog city={sourceFor} onClose={() => setSourceFor(undefined)} />}
      {routingFor !== undefined && (
        <CarRoutingDialog
          city={routingFor}
          current={routeOf(routingFor.code)}
          onClose={() => setRoutingFor(undefined)}
        />
      )}
    </section>
  );
}

function VisibilityToggle({ city }: { city: AdminCity }) {
  const update = useUpdateCity();
  return (
    <span className="visibility">
      <Badge tone={city.isEnabled ? 'success' : 'neutral'}>{city.isEnabled ? 'shown' : 'hidden'}</Badge>
      <Button
        size="sm"
        loading={update.isPending}
        aria-label={`${city.isEnabled ? 'Hide' : 'Show'} ${city.name}`}
        onClick={() => update.mutate({ code: city.code, change: { isEnabled: !city.isEnabled } })}
      >
        {city.isEnabled ? 'Hide' : 'Show'}
      </Button>
    </span>
  );
}

const EMPTY_CITY: Record<CityField, string> = { code: '', name: '', countryCode: '', timezone: '' };

function AddCityForm() {
  const search = useBoundarySearch();
  const create = useCreateCity();
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<BoundaryCandidate | undefined>(undefined);
  const [values, setValues] = useState(EMPTY_CITY);
  const [errors, setErrors] = useState<FieldErrors<CityField>>({});
  const [message, setMessage] = useState<{ error: boolean; text: string } | undefined>(undefined);

  const find = (e: FormEvent) => {
    e.preventDefault();
    setChosen(undefined);
    setMessage(undefined);
    if (query.trim().length >= 2) {
      search.mutate(query.trim());
    }
  };

  const choose = (candidate: BoundaryCandidate) => {
    setChosen(candidate);
    setErrors({});
    setValues({
      code: suggestCode(candidate.name),
      name: candidate.name,
      countryCode: candidate.countryCode ?? '',
      timezone: '',
    });
  };

  const field = (name: CityField) => ({
    value: values[name],
    error: errors[name],
    onChange: (e: { target: { value: string } }) => {
      setValues({ ...values, [name]: e.target.value });
      setErrors({ ...errors, [name]: undefined });
    },
  });

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (chosen === undefined) {
      return;
    }
    const invalid = validateCity(values, TIME_ZONES);
    setErrors(invalid);
    if (hasErrors(invalid)) {
      return;
    }
    try {
      const city = await create.mutateAsync({ ...values, h3Resolution: 10, boundary: chosen.boundary });
      setMessage({
        error: false,
        text: `${city.name} added with ${city.cellCount.toLocaleString('en')} cells. Next: add its feed source, import it and activate the version.`,
      });
      setChosen(undefined);
      setValues(EMPTY_CITY);
      search.reset();
    } catch (err) {
      const fields = serverFieldErrors(err, {
        '/body/code': 'code',
        '/body/name': 'name',
        '/body/countryCode': 'countryCode',
        '/body/timezone': 'timezone',
      } as const);
      setErrors(fields);
      setMessage({ error: true, text: describeError(err) });
    }
  };

  const candidates = search.data ?? [];
  return (
    <div className="add-city">
      <h3>Add a city</h3>
      <form className="form" noValidate onSubmit={find} role="search" aria-label="Find a city boundary">
        <TextField
          label="City name"
          hint="The administrative boundary is taken from OpenStreetMap."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="e.g. Vilnius"
        />
        <div>
          <Button type="submit" loading={search.isPending}>
            Find
          </Button>
        </div>
      </form>
      {search.isError && (
        <p className="form-error" role="alert">
          {describeError(search.error)}
        </p>
      )}
      {search.isSuccess && candidates.length === 0 && <p className="hint">No city with a boundary found.</p>}
      {candidates.length > 0 && chosen === undefined && (
        <ul className="items candidates" aria-label="Places found">
          {candidates.map((c) => (
            <li key={c.osmId}>
              <Button size="sm" onClick={() => choose(c)}>
                {c.name}
              </Button>{' '}
              <span className="meta">{c.displayName}</span>
            </li>
          ))}
        </ul>
      )}
      {chosen !== undefined && (
        <form className="form" noValidate onSubmit={(e) => void add(e)} aria-label="New city">
          <Suspense fallback={<Skeleton lines={4} variant="card" />}>
            <AreaPreview area={chosen.boundary} bounds={chosen.bounds} label={`Boundary of ${chosen.displayName}`} />
          </Suspense>
          <p className="meta">{chosen.displayName}</p>
          <TextField label="Code" hint="Three letters, used in addresses (/cities/vno)." {...field('code')} />
          <TextField label="Name" {...field('name')} />
          <TextField label="Country code" {...field('countryCode')} />
          <Select label="Time zone" {...field('timezone')}>
            <option value="">choose…</option>
            {TIME_ZONES.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </Select>
          <div className="row-actions">
            <Button type="submit" variant="primary" loading={create.isPending}>
              Add the city
            </Button>
            <Button onClick={() => setChosen(undefined)}>Back</Button>
          </div>
        </form>
      )}
      {message !== undefined && (
        <p className={message.error ? 'form-error' : 'hint'} role={message.error ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}
    </div>
  );
}

const EMPTY_SOURCE: Record<SourceField, string> = { code: '', name: '', url: '', license: '' };

function FeedSourceDialog({ city, onClose }: { city: AdminCity; onClose: () => void }) {
  const add = useAddFeedSource();
  const [values, setValues] = useState({ ...EMPTY_SOURCE, code: `${city.code}_` });
  const [errors, setErrors] = useState<FieldErrors<SourceField>>({});
  const [error, setError] = useState<string | undefined>(undefined);
  const field = (name: SourceField) => ({
    value: values[name],
    error: errors[name],
    onChange: (e: { target: { value: string } }) => setValues({ ...values, [name]: e.target.value }),
  });
  const save = async () => {
    const invalid = validateFeedSource(values);
    setErrors(invalid);
    if (hasErrors(invalid)) {
      return;
    }
    try {
      await add.mutateAsync({ cityCode: city.code, source: values });
      onClose();
    } catch (err) {
      setError(describeError(err));
    }
  };
  return (
    <Dialog
      open
      title={`Feed source of ${city.name}`}
      confirmLabel="Add"
      busy={add.isPending}
      onCancel={onClose}
      onConfirm={() => void save()}
    >
      <p className="hint">A GTFS zip the server downloads; import it from the Import form afterwards.</p>
      <TextField label="Code" {...field('code')} />
      <TextField label="Name" {...field('name')} />
      <TextField label="Address of the GTFS zip" type="url" {...field('url')} />
      <TextField label="Licence" {...field('license')} />
      {error !== undefined && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}

function CarRoutingDialog({
  city,
  current,
  onClose,
}: {
  city: AdminCity;
  current: CarRouting | undefined;
  onClose: () => void;
}) {
  const set = useSetCarRouting();
  const [url, setUrl] = useState(current?.source === 'admin' ? (current.osrmUrl ?? '') : '');
  const [urlError, setUrlError] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const save = async (osrmUrl: string | undefined) => {
    if (osrmUrl !== undefined) {
      const invalid = validateOsrmUrl(osrmUrl);
      setUrlError(invalid);
      if (invalid !== undefined) {
        return;
      }
    }
    try {
      await set.mutateAsync({ cityCode: city.code, osrmUrl: osrmUrl?.trim() });
      onClose();
    } catch (err) {
      setError(describeError(err));
    }
  };
  return (
    <Dialog
      open
      title={`Car routing of ${city.name}`}
      confirmLabel="Use this server"
      busy={set.isPending}
      onCancel={onClose}
      onConfirm={() => void save(url)}
    >
      <p className="hint">
        Now: {current === undefined ? '—' : ROUTING_LABEL[current.source]}
        {current?.osrmUrl != null && <> ({current.osrmUrl})</>}. New maps of the city use the server set here.
      </p>
      <TextField
        label="OSRM server"
        type="url"
        value={url}
        error={urlError}
        placeholder="https://router.project-osrm.org"
        onChange={(e) => setUrl(e.target.value)}
      />
      {current?.source === 'admin' && (
        <Button size="sm" onClick={() => void save(undefined)}>
          Use the configured or default server again
        </Button>
      )}
      {error !== undefined && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
